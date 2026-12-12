import { useState, type FormEvent } from "react";
import { Plus, Users, X } from "lucide-react";
import type { FamilyProfile } from "../profiles";

export default function ProfilePicker({
  profiles, activeId, disabled, onChoose, onCreate, onRename, onRemove,
}: {
  profiles: readonly FamilyProfile[];
  activeId: string;
  disabled: boolean;
  onChoose: (id: string) => void;
  onCreate: (name: string) => void;
  onRename: (name: string) => void;
  onRemove: () => void;
}) {
  const [mode, setMode] = useState<"idle" | "create" | "rename" | "remove">("idle");
  const [name, setName] = useState("");
  const [error, setError] = useState("");

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      if (mode === "rename") onRename(name);
      else onCreate(name);
      setName("");
      setError("");
      setMode("idle");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not add this profile.");
    }
  }

  const active = profiles.find((profile) => profile.id === activeId);
  const canAdd = profiles.length < 20;

  return <div className="soc-profile-picker" role="group" aria-label="Family members">
    <div className="soc-profile-heading"><Users size={15} aria-hidden="true"/> FAMILY LIBRARY</div>
    {active && <label className="soc-profile-select">
      <span className="sr-only">Choose family profile</span>
      <span className="soc-profile-avatar" aria-hidden="true" style={{ background: active.accent }}>
        {active.displayName.trim().slice(0, 1).toUpperCase()}
      </span>
      <select value={activeId} onChange={(event) => onChoose(event.target.value)} disabled={disabled}
        aria-label="Current family profile">
        {profiles.map((profile) => <option value={profile.id} key={profile.id}>{profile.displayName}</option>)}
      </select>
    </label>}
    {mode === "remove" && active ? <div role="group" aria-label="Confirm profile removal">
      <p>Remove {active.displayName} and clear this profile’s preview? Keep a backup of the original ZIP for reimport. The ZIP stays unchanged.</p>
      <div className="soc-profile-create-actions">
        <button type="button" disabled={disabled} onClick={() => setMode("idle")}>Cancel</button>
        <button type="button" disabled={disabled} onClick={onRemove}>Remove profile</button>
      </div>
    </div> : mode !== "idle" || !active ? <form className="soc-profile-create" onSubmit={submit}>
      <label htmlFor="new-profile-name">Profile name</label>
      <input id="new-profile-name" value={name} maxLength={50} disabled={disabled} autoFocus
        placeholder="e.g. Alex" onChange={(event) => setName(event.target.value)} autoComplete="off" required/>
      {error && <p className="soc-profile-error" role="alert">{error}</p>}
      <div className="soc-profile-create-actions">
        <button type="submit" disabled={disabled || !name.trim()}>{mode === "rename" ? "Save name" : "Create profile"}</button>
        {active && <button type="button" aria-label="Cancel" disabled={disabled}
          onClick={() => { setMode("idle"); setName(""); setError(""); }}><X size={16} aria-hidden="true"/></button>}
      </div>
    </form> : <div className="soc-profile-tools">
      {canAdd && <button type="button" className="soc-add-profile" disabled={disabled}
        onClick={() => setMode("create")}><Plus size={15} aria-hidden="true"/> Add family member</button>}
      <button type="button" className="soc-add-profile" disabled={disabled}
        onClick={() => { setName(active.displayName); setMode("rename"); }}>Rename</button>
      <button type="button" className="soc-add-profile" disabled={disabled}
        onClick={() => setMode("remove")}>Remove…</button>
    </div>}
    <p className="soc-profile-caution">Profile selection organizes local data; it is not a password or privacy lock.</p>
  </div>;
}
