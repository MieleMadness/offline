import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ChevronDown, UsersRound } from "lucide-react";
import type { ArchiveEntry } from "../archive";
import { decodeLocalPhoto } from "../embedded-photo-search";
import type { FaceEngine } from "../face-engine";
import {
  FACE_MODEL_REVISION,
  addFaceExample,
  forgetPerson,
  groupFaces,
  personKey,
  relabelFaceExample,
  renameSavedPerson,
  removeFaceExample,
  savedPeople,
  suggestPerson,
  type FaceGroup,
  type FaceReference,
  type FoundFace,
} from "../face-data";

let engine: Promise<FaceEngine> | null = null;
function localEngine() {
  if (!engine)
    engine = import("../face-engine")
      .then(({ createFaceEngine }) =>
        createFaceEngine(
          async (id) =>
            new Uint8Array(
              await invoke<ArrayBuffer>("load_face_model", { id }),
            ),
        ),
      )
      .catch((error) => {
        engine = null;
        throw error;
      });
  return engine;
}
export default function FacePanel({
  photos,
  zipPath,
  sourceSha256,
  protectedWorkspace,
  references,
  onSave,
  disabled,
}: {
  photos: readonly ArchiveEntry[];
  zipPath: string | null;
  sourceSha256?: string;
  protectedWorkspace: boolean;
  references: FaceReference[];
  onSave: (references: FaceReference[]) => Promise<void>;
  disabled: boolean;
}) {
  const [ready, setReady] = useState(false),
    [consent, setConsent] = useState(false),
    [busy, setBusy] = useState("");
  const [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [groups, setGroups] = useState<FaceGroup[]>([]);
  const [names, setNames] = useState<Record<string, string>>({});
  const [editing, setEditing] = useState<{ id: string; key: string; name: string } | null>(null);
  const [renaming, setRenaming] = useState<{ key: string; name: string; originalName: string } | null>(null);
  const alive = useRef(true),
    cancelled = useRef(false),
    pending = useRef(false);
  const panelSummary = useRef<HTMLElement>(null);
  const exampleSummaries = useRef(new Map<string, HTMLElement>());
  const editButtons = useRef(new Map<string, HTMLButtonElement>());
  const renameButtons = useRef(new Map<string, HTMLButtonElement>());
  const stopped = () => !alive.current || cancelled.current;
  useEffect(() => {
    alive.current = true;
    void invoke<boolean>("face_models_ready")
      .then((value) => {
        if (alive.current) setReady(value);
      })
      .catch(() => {});
    return () => {
      alive.current = false;
      cancelled.current = true;
    };
  }, []);
  async function setup() {
    if (pending.current) return;
    pending.current = true;
    setBusy("Downloading and verifying public face models…");
    setError("");
    try {
      await invoke("download_face_models");
      if (alive.current) {
        setReady(true);
        setNotice(
          "Face models are ready. Scans now work without a network connection.",
        );
      }
    } catch (cause) {
      if (alive.current) setError(String(cause));
    } finally {
      pending.current = false;
      if (alive.current) setBusy("");
    }
  }
  async function scan() {
    if (
      pending.current ||
      !zipPath ||
      !sourceSha256 ||
      !protectedWorkspace ||
      !consent
    )
      return;
    const supported = photos.filter(
      (photo) =>
        /\.(jpe?g|png)$/i.test(photo.path) &&
        Number.isSafeInteger(photo.zipIndex),
    );
    if (!supported.length) {
      setNotice(
        "This page has no supported JPEG/PNG photos for face analysis.",
      );
      return;
    }
    pending.current = true;
    cancelled.current = false;
    setGroups([]);
    setNames({});
    setError("");
    setNotice("");
    setBusy("Verifying this workspace's original ZIP…");
    let token: string | undefined;
    try {
      token = await invoke<string>("open_face_source", {
        path: zipPath,
        expected: sourceSha256,
      });
      if (stopped()) return;
      setBusy("Loading local face models…");
      const model = await localEngine();
      if (stopped()) return;
      const faces: FoundFace[] = [];
      let skipped = 0;
      for (const [index, photo] of supported.entries()) {
        if (stopped()) break;
        setBusy(`Checking faces ${index + 1} of ${supported.length}…`);
        let bytes: Uint8Array | undefined;
        try {
          const image = await invoke<{ mime: string; data: string }>(
            "read_face_photo",
            { token, member: photo.path, index: photo.zipIndex },
          );
          if (stopped()) break;
          if (!["image/jpeg", "image/png"].includes(image.mime))
            throw new Error("Unsupported image type");
          bytes = decodeLocalPhoto(image.data);
          const hash = Array.from(
            new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
            (value) => value.toString(16).padStart(2, "0"),
          ).join("");
          const detected = await model.analyze(bytes, stopped);
          if (stopped()) break;
          faces.push(
            ...detected.map((face) => ({
              ...face,
              photo: photo.path,
              photoSha256: hash,
            })),
          );
        } catch (cause) {
          if (stopped()) break;
          if (
            /session|closed|verified ZIP|source|checksum|model|dimensions|incompatible/i.test(
              String(cause),
            )
          )
            throw cause;
          skipped++;
        } finally {
          bytes?.fill(0);
        }
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      if (alive.current) {
        setGroups(groupFaces(faces));
        setNotice(
          `${faces.length} faces found on this page. ${skipped} JPEG/PNG photos could not be analyzed; ${photos.length - supported.length} other formats excluded.${cancelled.current ? " Scan stopped." : ""}`,
        );
      }
    } catch (cause) {
      if (alive.current)
        setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (token) await invoke("close_face_source", { token }).catch(() => {});
      pending.current = false;
      if (alive.current) {
        setBusy("");
        if (cancelled.current)
          setNotice(
            (current) => current || "Scan stopped. No face results were saved.",
          );
      }
    }
  }
  async function remember(group: FaceGroup) {
    const name = (names[group.id] ?? "").trim();
    if (!name || !sourceSha256 || pending.current) return;
    pending.current = true;
    setBusy("Saving an encrypted face reference…");
    setError("");
    try {
      const face = group.faces[0]!;
      const reference: FaceReference = {
        id: crypto.randomUUID(),
        name,
        sourceSha256,
        photoSha256: face.photoSha256,
        member: face.photo,
        box: face.box,
        embedding: face.embedding,
        modelRevision: FACE_MODEL_REVISION,
      };
      const next = addFaceExample(references, reference);
      if (next.length === references.length) {
        setNotice("This face example is already saved. Use a different photo to add another example.");
        return;
      }
      await onSave(next);
      if (alive.current)
        setNotice(`Saved a face example for ${next[next.length - 1]!.name} in this encrypted workspace.`);
    } catch (cause) {
      if (alive.current)
        setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      pending.current = false;
      if (alive.current) setBusy("");
    }
  }
  async function forget(key: string, exampleId?: string) {
    if (pending.current || disabled || !protectedWorkspace) return;
    pending.current = true;
    setBusy(exampleId ? "Removing the saved face example…" : "Removing the saved face references…");
    setError("");
    setNotice("");
    try {
      await onSave(exampleId ? removeFaceExample(references, key, exampleId) : forgetPerson(references, key));
      if (alive.current) {
        setNotice(exampleId
          ? "Example removed from this workspace. Other examples and existing backups are unchanged."
          : "All saved examples for this person were removed from this workspace. Existing backups are unchanged.");
        requestAnimationFrame(() => {
          if (alive.current) (exampleSummaries.current.get(key) ?? panelSummary.current)?.focus();
        });
      }
    } catch (cause) {
      if (alive.current) setError(String(cause));
    } finally {
      pending.current = false;
      if (alive.current) setBusy("");
    }
  }
  async function saveExampleName() {
    if (!editing || pending.current || disabled || !protectedWorkspace) return;
    pending.current = true;
    setBusy("Saving the corrected example name…");
    setError("");
    setNotice("");
    try {
      const next = relabelFaceExample(references, editing.key, editing.id, editing.name);
      const corrected = next.find(reference => reference.id === editing.id)!;
      await onSave(next);
      if (alive.current) {
        setEditing(null);
        setNotice(`Example is now saved for ${corrected.name}. Other examples and existing backups are unchanged.`);
        requestAnimationFrame(() => {
          if (alive.current) (exampleSummaries.current.get(personKey(corrected.name)) ?? panelSummary.current)?.focus();
        });
      }
    } catch (cause) {
      if (alive.current) setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      pending.current = false;
      if (alive.current) setBusy("");
    }
  }
  async function savePersonName() {
    if (!renaming || pending.current || disabled || !protectedWorkspace) return;
    pending.current = true;
    setBusy("Saving the person's name…");
    setError("");
    setNotice("");
    try {
      const next = renameSavedPerson(references, renaming.key, renaming.name);
      const name = renaming.name.trim();
      await onSave(next);
      if (alive.current) {
        setRenaming(null);
        setNotice(`All examples for this person are now saved as ${name}. Existing backups are unchanged.`);
        requestAnimationFrame(() => {
          if (alive.current) (renameButtons.current.get(personKey(name)) ?? panelSummary.current)?.focus();
        });
      }
    } catch (cause) {
      if (alive.current) setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      pending.current = false;
      if (alive.current) setBusy("");
    }
  }
  const blocked = disabled || !!busy;
  const editingActive = !!editing || !!renaming;
  return (
    <details className="soc-face-panel">
      <summary ref={panelSummary}>
        <UsersRound size={18} aria-hidden="true" />{" "}
        <span>People in these photos</span>
        <ChevronDown size={16} aria-hidden="true" />
      </summary>
      <p>
        Find similar faces in the photos on this page. Matching can be wrong;
        you supply the names. Saved name references stay encrypted in this
        workspace and its preview backups. Other face results disappear when you
        leave this page, lock, or switch profiles.
      </p>
      <p>Use the same name to add examples from different photos. Choose distinct names for different people. Forget removes all examples for that person from this workspace.</p>
      {!ready && (
        <button type="button" onClick={setup} disabled={blocked}>
          Set up local faces · 37 MiB download
        </button>
      )}
      {!protectedWorkspace && (
        <p>Save an encrypted copy of this workspace before analyzing faces.</p>
      )}
      {!sourceSha256 && (
        <p>
          Re-import the original ZIP to enable verified face analysis for this
          older preview.
        </p>
      )}
      {!zipPath && (
        <p>Connect the original ZIP to analyze the current photo page.</p>
      )}
      <label className="soc-face-consent">
        <input
          type="checkbox"
          checked={consent}
          disabled={blocked}
          onChange={(event) => setConsent(event.target.checked)}
        />{" "}
        Analyze faces locally in this workspace
      </label>
      <div className="soc-face-actions">
        <button
          type="button"
          onClick={scan}
          disabled={
            blocked ||
            editingActive ||
            !ready ||
            !consent ||
            !protectedWorkspace ||
            !sourceSha256 ||
            !zipPath ||
            !photos.length
          }
        >
          Find faces on this page
        </button>
        {busy &&
          !busy.startsWith("Saving") &&
          !busy.startsWith("Removing") &&
          !busy.startsWith("Downloading") && (
            <button
              type="button"
              onClick={() => {
                cancelled.current = true;
                setBusy("Stopping after the current photo…");
              }}
            >
              Stop scan
            </button>
          )}
      </div>
      {busy && <p role="status">{busy}</p>}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {references.length > 0 && (
        <div className="soc-face-saved">
          <strong>Saved people</strong>
          <ul>
            {savedPeople(references).map((person) => (
              <li key={person.key}>
                <div className="soc-face-person-heading">
                <span>{person.name} · {person.examples} example{person.examples === 1 ? "" : "s"}</span>
                <div className="soc-face-person-actions">
                <button type="button" disabled={blocked || editingActive || !protectedWorkspace}
                  ref={element => {
                    if (element) renameButtons.current.set(person.key, element);
                    else renameButtons.current.delete(person.key);
                  }}
                  aria-label={`Rename ${person.name} and all their saved examples`}
                  onClick={() => {
                    setRenaming({key: person.key, name: person.name, originalName: person.name});
                    setError("");
                  }}>Rename person</button>
                <button
                  type="button"
                  disabled={blocked || editingActive}
                  onClick={() => forget(person.key)}
                  aria-label={`Forget all saved face examples for ${person.name}`}
                >
                  Forget
                </button>
                </div>
                </div>
                {renaming?.key === person.key && <form className="soc-face-person-editor soc-face-name-editor"
                  onSubmit={event => { event.preventDefault(); void savePersonName(); }}>
                  <label>Person's name
                    <input value={renaming.name} maxLength={80} disabled={blocked} autoFocus autoComplete="off"
                      onChange={event => setRenaming({...renaming, name: event.target.value})}/>
                  </label>
                  <p>Updates all {person.examples} saved example{person.examples === 1 ? "" : "s"} for {person.name}. Choose a name that is not already used by another saved person.</p>
                  <div>
                    <button type="submit" disabled={blocked || !renaming.name.trim() || renaming.name.trim() === renaming.originalName}>Save person name</button>
                    <button type="button" disabled={blocked} onClick={() => {
                      const key = renaming.key;
                      setRenaming(null);
                      setError("");
                      requestAnimationFrame(() => {
                        if (alive.current) (renameButtons.current.get(key) ?? panelSummary.current)?.focus();
                      });
                    }}>Cancel</button>
                  </div>
                </form>}
                <details className="soc-face-examples">
                  <summary
                    ref={element => {
                      if (element) exampleSummaries.current.set(person.key, element);
                      else exampleSummaries.current.delete(person.key);
                    }}
                    aria-label={`Review ${person.examples} saved examples for ${person.name}`}>
                    Review examples <ChevronDown size={16} aria-hidden="true"/>
                  </summary>
                  <ul>
                    {references.filter(reference => personKey(reference.name) === person.key).map((reference, index) => {
                      const preview = reference.modelRevision === FACE_MODEL_REVISION
                        ? groups.flatMap(group => group.faces).find(face =>
                          face.photoSha256 === reference.photoSha256 &&
                          face.box.every((value, coordinate) => value === reference.box[coordinate]))
                        : undefined;
                      return <li key={reference.id}>
                        {preview && <img src={preview.thumbnail} width={56} height={56}
                          alt={`Current scan preview of example ${index + 1} for ${person.name}`}/>}
                        <div><span>Example {index + 1} · {reference.member}</span>
                          {!preview && <span className="soc-soft-caption">{reference.modelRevision === FACE_MODEL_REVISION
                            ? "Scan this photo's page to preview."
                            : "Saved with an older model; excluded from matching."}</span>}
                        </div>
                        <button type="button" disabled={blocked || !protectedWorkspace || editingActive}
                          ref={element => {
                            if (element) editButtons.current.set(reference.id, element);
                            else editButtons.current.delete(reference.id);
                          }}
                          aria-label={`Change name for example ${index + 1} of ${person.name}`}
                          onClick={() => {
                            setEditing({id: reference.id, key: person.key, name: reference.name});
                            setError("");
                          }}>Change name</button>
                        <button type="button" disabled={blocked || !protectedWorkspace || editingActive}
                          aria-label={`Remove example ${index + 1} for ${person.name}`}
                          onClick={() => forget(person.key, reference.id)}>Remove example</button>
                        {editing?.id === reference.id && <form className="soc-face-example-editor soc-face-name-editor"
                          onSubmit={event => { event.preventDefault(); void saveExampleName(); }}>
                          <label>Name for this example
                            <input value={editing.name} maxLength={80} disabled={blocked}
                              autoFocus autoComplete="off"
                              onChange={event => setEditing({...editing, name: event.target.value})}/>
                          </label>
                          <p>Using an existing name moves this example to that person's saved examples. Other examples keep their names.</p>
                          <div>
                            <button type="submit" disabled={blocked || !editing.name.trim() || personKey(editing.name) === person.key}>Save name</button>
                            <button type="button" disabled={blocked} onClick={() => {
                              const id = editing.id;
                              setEditing(null);
                              setError("");
                              requestAnimationFrame(() => {
                                if (alive.current) (editButtons.current.get(id) ?? panelSummary.current)?.focus();
                              });
                            }}>Cancel</button>
                          </div>
                        </form>}
                      </li>;
                    })}
                  </ul>
                </details>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="soc-face-groups">
        {groups.map((group) => {
          const suggestion = suggestPerson(group.faces[0]!, references);
          return (
            <section
              key={group.id}
              className="soc-face-group"
              aria-label={`Similar face group ${Number(group.id) + 1}`}
            >
              <div className="soc-face-crops">
                {group.faces.map((face, index) => (
                  <img
                    key={index}
                    src={face.thumbnail}
                    alt={`Face candidate ${index + 1} in this group`}
                    width={72}
                    height={72}
                  />
                ))}
              </div>
              <p>
                {group.faces.length} similar face
                {group.faces.length === 1 ? "" : "s"}
                {suggestion ? ` · Possible match: ${suggestion.name}` : ""}
              </p>
              <label>
                Name this person
                <input
                  maxLength={80}
                  value={names[group.id] ?? ""}
                  disabled={blocked}
                  onChange={(event) =>
                    setNames((current) => ({
                      ...current,
                      [group.id]: event.target.value,
                    }))
                  }
                />
              </label>
              <button
                type="button"
                disabled={blocked || editingActive || !(names[group.id] ?? "").trim()}
                onClick={() => remember(group)}
              >
                Remember this person
              </button>
              <span className="soc-soft-caption">
                Saves the first face as an example. An existing name adds an
                example without replacing earlier ones.
              </span>
            </section>
          );
        })}
      </div>
      <p className="soc-soft-caption">
        Current-page matching only · JPEG/PNG under 4 MiB and 25 megapixels · up
        to 20 faces per photo. Full-library face indexing and manual group
        corrections are still planned.
      </p>
    </details>
  );
}
