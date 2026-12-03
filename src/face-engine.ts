import { FACE_DIMENSIONS, normalizedFace, type FaceBox } from "./face-data";
import manifest from "../models/faces.manifest.json";
import type * as Ort from "onnxruntime-web";
import wasmUrl from "../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm?url";

const SIDE = 640;
type Point = [number, number];
export interface Detection {
  box: FaceBox;
  points: Point[];
  score: number;
}
const target: Point[] = [
  [38.2946, 51.6963],
  [73.5318, 51.5014],
  [56.0252, 71.7366],
  [41.5493, 92.3655],
  [70.7299, 92.2041],
];

/** Least-squares similarity transform, mapping detector landmarks to SFace's template. */
export function alignFace(
  points: readonly Point[],
): [number, number, number, number, number, number] {
  if (
    points.length !== 5 ||
    points.some(
      (point) => point.length !== 2 || point.some((v) => !Number.isFinite(v)),
    )
  )
    throw new Error("Invalid face landmarks.");
  const sx = points.reduce((s, p) => s + p[0], 0) / 5,
    sy = points.reduce((s, p) => s + p[1], 0) / 5;
  const tx = target.reduce((s, p) => s + p[0], 0) / 5,
    ty = target.reduce((s, p) => s + p[1], 0) / 5;
  let dot = 0,
    cross = 0,
    norm = 0;
  for (let i = 0; i < 5; i++) {
    const x = points[i]![0] - sx,
      y = points[i]![1] - sy,
      u = target[i]![0] - tx,
      v = target[i]![1] - ty;
    dot += x * u + y * v;
    cross += x * v - y * u;
    norm += x * x + y * y;
  }
  if (norm < 1e-6) throw new Error("The detected face could not be aligned.");
  const a = dot / norm,
    b = cross / norm;
  if (
    !Number.isFinite(a) ||
    !Number.isFinite(b) ||
    Math.hypot(a, b) < 1e-5 ||
    Math.hypot(a, b) > 100
  )
    throw new Error("The detected face could not be aligned safely.");
  return [a, b, -b, a, tx - a * sx + b * sy, ty - b * sx - a * sy];
}
function overlap(a: FaceBox, b: FaceBox) {
  const intersection =
    Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0])) *
    Math.max(0, Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]));
  return intersection / (a[2] * a[3] + b[2] * b[3] - intersection);
}
export function decodeFaces(
  outputs: Record<string, ArrayLike<number>>,
  width: number,
  height: number,
): Detection[] {
  const result: Detection[] = [];
  for (const stride of [8, 16, 32]) {
    const columns = SIDE / stride,
      count = columns * columns;
    const cls = outputs[`cls_${stride}`],
      obj = outputs[`obj_${stride}`],
      bbox = outputs[`bbox_${stride}`],
      kps = outputs[`kps_${stride}`];
    if (
      !cls ||
      !obj ||
      !bbox ||
      !kps ||
      cls.length !== count ||
      obj.length !== count ||
      bbox.length !== count * 4 ||
      kps.length !== count * 10
    )
      throw new Error("The face detector returned incompatible outputs.");
    for (let i = 0; i < count; i++) {
      const score = Math.sqrt(
        Math.max(0, Math.min(1, cls[i]!)) * Math.max(0, Math.min(1, obj[i]!)),
      );
      if (!Number.isFinite(score) || score < 0.9) continue;
      const x = i % columns,
        y = Math.floor(i / columns),
        w = Math.exp(bbox[i * 4 + 2]!) * stride,
        h = Math.exp(bbox[i * 4 + 3]!) * stride;
      const left = (x + bbox[i * 4]!) * stride - w / 2,
        top = (y + bbox[i * 4 + 1]!) * stride - h / 2;
      if (![left, top, w, h].every(Number.isFinite) || w < 8 || h < 8) continue;
      const x0 = Math.max(0, left),
        y0 = Math.max(0, top),
        x1 = Math.min(width, left + w),
        y1 = Math.min(height, top + h);
      if (x1 <= x0 || y1 <= y0) continue;
      const points = Array.from(
        { length: 5 },
        (_, j): Point => [
          (kps[i * 10 + j * 2]! + x) * stride,
          (kps[i * 10 + j * 2 + 1]! + y) * stride,
        ],
      );
      if (points.some((p) => p.some((v) => !Number.isFinite(v)))) continue;
      result.push({ box: [x0, y0, x1 - x0, y1 - y0], points, score });
    }
  }
  const kept: Detection[] = [];
  for (const face of result.sort((a, b) => b.score - a.score)) {
    if (kept.every((other) => overlap(other.box, face.box) < 0.3))
      kept.push(face);
    if (kept.length === 20) break;
  }
  return kept;
}
function canvas(width: number, height: number) {
  const element = document.createElement("canvas");
  element.width = width;
  element.height = height;
  const context = element.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("Local image processing is unavailable.");
  return { element, context };
}
function tensor(
  ort: typeof Ort,
  context: CanvasRenderingContext2D,
  side: number,
  rgb: boolean,
) {
  const pixels = context.getImageData(0, 0, side, side).data;
  const data = new Float32Array(side * side * 3);
  for (let i = 0; i < side * side; i++) {
    data[i] = pixels[i * 4 + (rgb ? 0 : 2)]!;
    data[i + side * side] = pixels[i * 4 + 1]!;
    data[i + side * side * 2] = pixels[i * 4 + (rgb ? 2 : 0)]!;
  }
  return new ort.Tensor("float32", data, [1, 3, side, side]);
}
export interface FaceEngine {
  analyze(
    bytes: Uint8Array,
    stopped: () => boolean,
  ): Promise<Array<{ box: FaceBox; embedding: number[]; thumbnail: string }>>;
  dispose(): Promise<void>;
}
export async function createFaceEngine(
  load: (id: string) => Promise<Uint8Array>,
): Promise<FaceEngine> {
  const ort = await import("onnxruntime-web/wasm");
  const base = new URL(
    import.meta.env.BASE_URL + "face-runtime/",
    document.baseURI,
  ).href;
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = false;
  ort.env.wasm.wasmPaths = {
    mjs: base + "ort-wasm-simd-threaded.mjs",
    wasm: new URL(wasmUrl, document.baseURI).href,
  };
  const sessions: Ort.InferenceSession[] = [];
  try {
    for (const spec of manifest.models) {
      const bytes = await load(spec.id);
      const hash = Array.from(
        new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
        (v) => v.toString(16).padStart(2, "0"),
      ).join("");
      if (hash !== spec.sha256 || bytes.length !== spec.bytes)
        throw new Error("The local face model failed verification.");
      try {
        sessions.push(
          await ort.InferenceSession.create(bytes, {
            executionProviders: ["wasm"],
            graphOptimizationLevel: "all",
          }),
        );
      } finally {
        bytes.fill(0);
      }
    }
  } catch (error) {
    for (const session of sessions) await session.release();
    throw error;
  }
  const detector = sessions[0]!,
    recognizer = sessions[1]!;
  let queue = Promise.resolve(),
    closed = false;
  return {
    analyze(bytes, stopped) {
      const run = queue.then(async () => {
        if (closed) throw new Error("The local face model session is closed.");
        if (stopped()) return [];
        const image = await createImageBitmap(
          new Blob([new Uint8Array(bytes)], {
            type: bytes[0] === 137 ? "image/png" : "image/jpeg",
          }),
        );
        try {
          if (image.width * image.height > 25_000_000)
            throw new Error(
              "The photo exceeds the 25-megapixel face-analysis limit.",
            );
          const scale = Math.min(SIDE / image.width, SIDE / image.height),
            width = image.width * scale,
            height = image.height * scale;
          const preview = canvas(SIDE, SIDE);
          preview.context.fillStyle = "black";
          preview.context.fillRect(0, 0, SIDE, SIDE);
          preview.context.drawImage(image, 0, 0, width, height);
          const input = tensor(ort, preview.context, SIDE, false);
          let detections: Detection[];
          let outputs: Ort.InferenceSession.ReturnType | undefined;
          try {
            outputs = await detector.run({ [detector.inputNames[0]!]: input });
            const data: Record<string, ArrayLike<number>> = {};
            for (const [name, value] of Object.entries(outputs))
              data[name] = value.data as Float32Array;
            detections = decodeFaces(data, width, height);
          } catch {
            throw new Error(
              "The local face model could not run detection. Check available memory and retry.",
            );
          } finally {
            (input.data as Float32Array).fill(0);
            input.dispose();
            if (outputs)
              Object.values(outputs).forEach((value) => {
                (value.data as Float32Array).fill(0);
                value.dispose();
              });
            preview.element.width = 0;
            preview.element.height = 0;
          }
          const result: Array<{
            box: FaceBox;
            embedding: number[];
            thumbnail: string;
          }> = [];
          for (const face of detections) {
            if (stopped()) return [];
            const aligned = canvas(112, 112),
              points = face.points.map(
                ([x, y]): Point => [x / scale, y / scale],
              );
            let transform: ReturnType<typeof alignFace>;
            try {
              transform = alignFace(points);
            } catch {
              continue;
            }
            aligned.context.setTransform(...transform);
            aligned.context.drawImage(image, 0, 0);
            aligned.context.resetTransform();
            const input = tensor(ort, aligned.context, 112, true);
            let outputs: Ort.InferenceSession.ReturnType | undefined;
            try {
              outputs = await recognizer.run({
                [recognizer.inputNames[0]!]: input,
              });
              const vector = Array.from(
                outputs[recognizer.outputNames[0]!]!.data as Float32Array,
              );
              if (vector.length !== FACE_DIMENSIONS)
                throw new Error(
                  "The face recognizer returned incompatible dimensions.",
                );
              result.push({
                box: [
                  face.box[0] / width,
                  face.box[1] / height,
                  face.box[2] / width,
                  face.box[3] / height,
                ],
                embedding: normalizedFace(vector),
                thumbnail: aligned.element.toDataURL("image/jpeg", 0.8),
              });
            } catch {
              throw new Error(
                "The local face model could not generate a compatible face embedding.",
              );
            } finally {
              (input.data as Float32Array).fill(0);
              input.dispose();
              if (outputs)
                Object.values(outputs).forEach((value) => {
                  (value.data as Float32Array).fill(0);
                  value.dispose();
                });
              aligned.element.width = 0;
              aligned.element.height = 0;
            }
            await new Promise((resolve) => setTimeout(resolve, 0));
          }
          return stopped() ? [] : result;
        } finally {
          image.close();
        }
      });
      queue = run.then(
        () => {},
        () => {},
      );
      return run;
    },
    async dispose() {
      closed = true;
      await queue;
      for (const session of sessions) await session.release();
    },
  };
}
