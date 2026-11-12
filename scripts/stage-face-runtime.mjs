import { readFile, mkdir, copyFile, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
const root = fileURLToPath(new URL("..", import.meta.url));
const runtime = resolve(root, "node_modules/onnxruntime-web");
if (
  JSON.parse(await readFile(resolve(runtime, "package.json"), "utf8"))
    .version !== "1.31.1"
) {
  throw new Error(
    "Install the pinned ONNX Runtime before staging face inference.",
  );
}
const output = resolve(root, "public/face-runtime");
await mkdir(output, { recursive: true });
// Vite emits the imported WASM asset once. Only its module loader is staged here.
await rm(resolve(output, "ort-wasm-simd-threaded.wasm"), { force: true });
for (const file of ["ort-wasm-simd-threaded.mjs"]) {
  await copyFile(resolve(runtime, "dist", file), resolve(output, file));
}
console.log(
  "[Offline Faces] Local CPU runtime staged. Model downloads remain opt-in.",
);
