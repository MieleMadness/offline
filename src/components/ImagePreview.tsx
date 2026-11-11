import { useEffect, useId, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import type { TextChunk } from "../text-index";

export default function ImagePreview({ record, sourceHash, sourceName, attachedPath, onAttach, onClose }: {
  record: TextChunk; sourceHash: string; sourceName: string; attachedPath: string | null;
  onAttach: (path: string | null) => void; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const alive = useRef(true);
  const pending = useRef(false);
  const [image, setImage] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const titleId = useId();

  async function load(path: string | null) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setImage("");
    setError("");
    try {
      const selected = path ?? await open({
        multiple: false, filters: [{ name: "Original image ZIP", extensions: ["zip"] }],
      });
      if (typeof selected !== "string" || !alive.current) return;
      const preview = await invoke<{ dataUrl: string }>("ai_preview_image", {
        path: selected, hash: sourceHash, index: Number(record.id), expectedPath: record.source,
      });
      if (!alive.current) return;
      onAttach(selected);
      setImage(preview.dataUrl);
    } catch (cause) {
      if (alive.current) {
        onAttach(null);
        setError(typeof cause === "string" ? cause : "This image could not be opened.");
      }
    } finally {
      pending.current = false;
      if (alive.current) setBusy(false);
    }
  }

  useEffect(() => {
    alive.current = true;
    const previous = document.activeElement;
    const element = dialog.current!;
    element.showModal();
    void load(attachedPath);
    return () => {
      alive.current = false;
      if (element.open) element.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);

  return <dialog ref={dialog} className="soc-image-preview" aria-labelledby={titleId} onCancel={onClose}>
    <header><h2 id={titleId}>{record.source}</h2>
      <button type="button" onClick={onClose} autoFocus>Close image</button></header>
    {busy && <p role="status">Verifying the archive and opening the image…</p>}
    {error && <p role="alert">{error}</p>}
    {image && <img src={image} alt={record.text} onError={() => {
      setImage(""); setError("The image could not be decoded.");
    }}/>}
    {!image && !busy && <div><p>Choose {sourceName} to view this indexed image.</p>
      <button type="button" onClick={() => load(null)}>Choose original ZIP</button></div>}
    <p className="soc-preview-caption"><strong>AI description</strong> {record.text}</p>
  </dialog>;
}
