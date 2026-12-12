import { useEffect, useRef, useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import {
  Archive, ArrowDownToLine, ArrowRight, CalendarDays, Check,
  ChevronRight, FileArchive, FolderOpen, Info, LockKeyhole, Menu,
  MessagesSquare, Search, ShieldCheck, X, type LucideIcon,
} from "lucide-react";
import { formatCount, formatNumber, formatSize } from "./archive";
import { meaningfulCount, type ImportedArchive } from "./social-model";
import Feed from "./components/Feed";
import Messages from "./components/Messages";
import Data from "./components/Data";
import Files from "./components/Files";
import { createProfile, openProfileStore, profileOwnedValue, renameProfile, safeActiveId, setProfileOwnedValue } from "./profiles";
import ProfilePicker from "./components/ProfilePicker";
import ImportSummary from "./components/ImportSummary";
import "./social.css";

type View = "feed" | "messages" | "data" | "files";
const stages = { opening: "Opening ZIP", inventory: "Checking archive entries", preview: "Building preview" };
type Progress = { stage: keyof typeof stages; completed: number; total: number };
const navigation: { id: View; name: string; icon: LucideIcon }[] = [
  { id: "feed", name: "My timeline", icon: CalendarDays },
  { id: "messages", name: "Messages", icon: MessagesSquare },
  { id: "data", name: "Your data", icon: ShieldCheck },
  { id: "files", name: "Archive files", icon: FileArchive },
];
const labels: Record<View, string> = {
  feed: "My timeline", messages: "Messages", data: "Your data", files: "Archive files",
};
const placeholders: Record<View, string> = {
  feed: "Search posts", messages: "Search people or messages",
  data: "Search collected data", files: "Search filenames",
};

export default function SocialApp() {
  const [store] = useState(openProfileStore);
  const [profiles, setProfiles] = useState(store.profiles);
  const [activeProfileId, setActiveProfileId] = useState<string>(() => safeActiveId(profiles));
  const [saved, setSaved] = useState(true);
  const [revision, setRevision] = useState(0);
  // Content is memory-only in the preview; cross-profile indexes are not shared.
  const [archivesByProfile, setArchivesByProfile] = useState<Record<string, ImportedArchive>>({});
  const activeProfile = profiles.find((profile) => profile.id === activeProfileId);
  const archive = activeProfile ? profileOwnedValue(archivesByProfile, activeProfileId) : null;
  const [view, setView] = useState<View>("feed");
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const job = useRef<{ id: string; cancelled: boolean } | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [stopping, setStopping] = useState(false);
  const [notice, setNotice] = useState("");
  const importButton = useRef<HTMLButtonElement>(null);
  const [error, setError] = useState("");
  const [compact, setCompact] = useState(() => window.matchMedia?.("(max-width: 720px)").matches ?? false);
  const menu = useRef<HTMLDialogElement>(null);
  const main = useRef<HTMLElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const media = window.matchMedia?.("(max-width: 720px)");
    if (!media) return;
    const resize = () => setCompact(media.matches);
    media.addEventListener("change", resize);
    return () => media.removeEventListener("change", resize);
  }, []);

  useEffect(() => {
    setSaved(store.save(profiles, activeProfileId));
  }, [store, profiles, activeProfileId]);

  function activate(id: string) {
    setNotice("");
    setActiveProfileId(id);
    setView("feed");
    setQuery("");
    setError("");
    menu.current?.close();
  };

  const addFamilyProfile = (name: string) => {
    const profile = createProfile(profiles, name, () => crypto.randomUUID(), Date.now());
    setProfiles([...profiles, profile]);
    activate(profile.id);
  };

  const removeActive = () => {
    if (busy || !activeProfile) return;
    const remaining = profiles.filter(p => p.id !== activeProfile.id);
    setProfiles(remaining);
    setArchivesByProfile(existing => {
      const next = { ...existing };
      delete next[activeProfile.id];
      return next;
    });
    activate(remaining[0]?.id ?? "");
  };

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (menu.current?.open) return;
      if (archive && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        searchRef.current?.focus();
      }
      if (event.key === "Escape" && document.activeElement === searchRef.current) {
        setQuery("");
        main.current?.focus();
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [archive]);

  function navigate(destination: View) {
    setView(destination);
    setQuery("");
    menu.current?.close();
    if (main.current) {
      main.current.scrollTop = 0;
      main.current.focus();
    }
  }

  function cancelImport() {
    const active = job.current;
    if (!active || active.cancelled) return;
    active.cancelled = true;
    setStopping(true);
    // Discard the result even if cancellation races the last native checkpoint.
    void invoke("cancel_import", { jobId: active.id }).catch(() => {
      if (job.current === active) setError("Couldn’t stop the reader. Its result will be discarded.");
    });
  }

  async function importZip() {
    if (busy) return;
    if (!activeProfile) {
      setError("Create a family profile before importing an archive.");
      return;
    }
    // Capture owner before any asynchronous file reading; never assign a result to a switched user.
    const ownerId = activeProfile.id;
    setError("");
    setNotice("");
    setBusy(true);
    try {
      const selected = await open({
        multiple: false,
        directory: false,
        filters: [{ name: "ZIP archives", extensions: ["zip"] }],
      });
      if (!selected || typeof selected !== "string") return;
      const active = { id: crypto.randomUUID(), cancelled: false };
      job.current = active;
      const channel = new Channel<Progress>(value => {
        if (job.current === active && !active.cancelled) setProgress(value);
      });
      const imported = await invoke<ImportedArchive>("import_archive", {
        path: selected, jobId: active.id, progress: channel,
      });
      if (active.cancelled) return;
      setArchivesByProfile((existing) => setProfileOwnedValue(existing, ownerId, imported));
      setRevision(value => value + 1);
      setView("feed");
      setQuery("");
    } catch (cause) {
      if (job.current?.cancelled) return;
      setError(typeof cause === "string"
        ? cause : "Offline couldn't open this ZIP. Check the file and try again.");
    } finally {
      if (job.current?.cancelled) {
        setNotice(archive ? "Import cancelled. Your previous preview is unchanged." : "Import cancelled.");
        requestAnimationFrame(() => importButton.current?.focus());
      }
      job.current = null;
      setStopping(false);
      setProgress(null);
      setBusy(false);
    }
  }

  const counts: Record<View, number> = {
    feed: archive?.social.posts.length ?? 0,
    messages: archive?.social.conversations.length ?? 0,
    data: archive?.social.dataCategories.length ?? 0,
    files: archive?.report.totalFiles ?? 0,
  };

  const library = <>
      {compact && <button type="button" className="soc-close-nav" onClick={() => menu.current?.close()}>
        <X size={18} aria-hidden="true"/> Close navigation
      </button>}
      <div className="soc-brand"><div className="soc-brand-logo"><Archive size={22} aria-hidden="true"/></div>
        <span><strong>offline<span>.</span></strong><small>YOUR DIGITAL HISTORY</small></span>
      </div>
      <ProfilePicker key={activeProfileId} profiles={profiles} activeId={activeProfileId} disabled={busy}
        onChoose={activate} onCreate={addFamilyProfile} onRemove={removeActive}
        onRename={name => setProfiles(renameProfile(profiles, activeProfileId, name))}/>
      <div className="soc-side-label">YOUR LIBRARY</div>
      <nav className="soc-nav" aria-label="Archive sections">
        {navigation.map(({ id, name, icon: Icon }) => <button key={id}
          type="button" className={"soc-nav-item " + (view === id ? "active" : "")}
          disabled={!archive} onClick={() => navigate(id)}
          aria-current={archive && view === id ? "page" : undefined}>
          <Icon size={19} aria-hidden="true"/><span>{name}</span>
          {archive && <small>{formatNumber(counts[id])}</small>}
        </button>)}
      </nav>
      <div className="soc-sidebar-bottom">
        {archive && <div className="soc-archive-identity"><FileArchive size={18} aria-hidden="true"/>
          <span><strong title={archive.report.archiveName}>{archive.report.archiveName}</strong>
            <small>{formatCount(archive.report.totalFiles, "file")} · {formatSize(archive.report.totalUncompressedBytes)}</small></span>
        </div>}
        <div className="soc-private"><LockKeyhole size={17} aria-hidden="true"/>
          <span><strong>Local archive preview</strong><small>Profile switch is not a security lock.</small></span>
        </div>
        <span className="soc-version">Offline v0.5.1 · Development preview</span>
      </div>
  </>;

  return <div className="soc-shell">
    {compact
      ? <dialog className="soc-sidebar" aria-label="Library navigation" ref={menu}>{library}</dialog>
      : <aside className="soc-sidebar" aria-label="Library navigation" tabIndex={0}>{library}</aside>}
    <div className="soc-main">
      <header className="soc-topbar">
        <div className="soc-crumb">
          {compact && <button type="button" className="soc-mobile-trigger" aria-label="Open navigation" aria-haspopup="dialog"
            onClick={() => menu.current?.showModal()}><Menu size={20}/></button>}
          <span>My archive</span><ChevronRight size={15} aria-hidden="true"/>
          <strong>{activeProfile ? activeProfile.displayName + " · " + labels[view] : "Family library"}</strong>
        </div>
        <div className="soc-top-controls">
          {archive && <label className="soc-top-search">
            <Search size={17} aria-hidden="true"/><span className="sr-only">{placeholders[view]}</span>
            <input ref={searchRef} type="search" placeholder={placeholders[view]} aria-keyshortcuts="Control+k Meta+k"
              value={query} onChange={(event) => setQuery(event.target.value)}/>
            <kbd aria-hidden="true">Ctrl K</kbd>
          </label>}
          <button type="button" className="soc-import" ref={importButton} onClick={importZip} disabled={busy || !activeProfile}
            title={activeProfile ? "Import for " + activeProfile.displayName : "Create a profile first"}
            aria-label={busy ? "Reading archive" : activeProfile ? "Import for " + activeProfile.displayName : "Create a profile first"}>
            <ArrowDownToLine size={17} aria-hidden="true"/>
            <span>{busy ? "Reading…" : activeProfile ? "Import for " + activeProfile.displayName : "Create a profile first"}</span>
          </button>
        </div>
      </header>
      <div role="status" className={progress || notice ? "soc-import-status" : "sr-only"}>
        {progress ? (stopping ? "Cancelling import…" : stages[progress.stage]) : notice}
      </div>
      {progress && <section className="soc-progress" aria-label="Import progress">
        <div>
          {progress.total > 0 && <>
            <progress aria-label={stages[progress.stage]} max={progress.total} value={progress.completed}/>
            <span>{formatNumber(progress.completed)} of {formatNumber(progress.total)} {progress.total === 1 ? "entry" : "entries"}</span>
          </>}
        </div>
        <button type="button" disabled={stopping} onClick={cancelImport}>Cancel import</button>
      </section>}
      {error && <div className="soc-error" role="alert"><Info size={19} aria-hidden="true"/>
        <span>{error}</span><button type="button" aria-label="Dismiss error" onClick={() => setError("")}><X size={18}/></button>
      </div>}
      {!saved && <div role="alert" className="soc-error">Profile changes could not be saved. Previous names may return when you reopen Offline.</div>}
      <main className="soc-scroll" ref={main} tabIndex={0} aria-label={archive ? labels[view] : "Welcome"}
        key={activeProfileId + ":" + revision}>
        {!archive ? <div className="soc-welcome"><div className="soc-welcome-inner">
          <div className="soc-welcome-symbol"><Archive size={27} aria-hidden="true"/></div>
          <h1>{activeProfile ? "Every memory has a place" : "Every story starts somewhere"}<span>.</span></h1>
          <p>{activeProfile
            ? "Welcome to " + activeProfile.displayName + "'s library. Bring a Facebook download to life with a familiar timeline, conversations and account activity."
            : "Create a profile for yourself or a family member. Each person has a separate archive view on this device."}</p>
          {!activeProfile ? <button type="button" className="soc-primary" onClick={() => {
            menu.current?.showModal();
            document.getElementById("new-profile-name")?.focus();
          }}>Set up a profile <ArrowRight size={17} aria-hidden="true"/></button> :
          <button type="button" className="soc-primary" onClick={importZip} disabled={busy}>
            <FolderOpen size={19} aria-hidden="true"/>{busy ? "Reading archive…" : "Choose your Facebook ZIP"}
            <ArrowRight size={17} aria-hidden="true"/>
          </button>}
          <div className="soc-welcome-facts">
            <span><Check size={15} aria-hidden="true"/> No password</span>
            <span><Check size={15} aria-hidden="true"/> No upload</span>
            <span><Check size={15} aria-hidden="true"/> Read-only source</span>
          </div>
          <div className="soc-welcome-tiles">
            <div><CalendarDays size={22} aria-hidden="true"/><strong>Your timeline</strong><span>Posts by date</span></div>
            <div><MessagesSquare size={22} aria-hidden="true"/><strong>Messages</strong><span>People & conversations</span></div>
            <div><ShieldCheck size={22} aria-hidden="true"/><strong>Your data</strong><span>See your export</span></div>
          </div>
          <p className="soc-preview-limit">Preview supports recognized Facebook HTML and JSON post, message and selected account-data layouts. Profile switching is organizational, not encrypted access. Actual media previews and more export variants are planned.</p>
        </div></div> : <>
          <ImportSummary archive={archive} ownerName={activeProfile?.displayName ?? "Family member"}/>
          {view === "feed" && <Feed archive={archive} query={query}/>}
          {view === "messages" && <Messages archive={archive} query={query}/>}
          {view === "data" && <Data archive={archive} query={query}/>}
          {view === "files" && <Files report={archive.report} query={query}/>}
          <footer className="soc-bottom-status"><span><LockKeyhole size={13} aria-hidden="true"/> Files stay on this device</span>
            <span>{formatCount(archive.social.filesRead, "HTML/JSON file")} · {formatCount(meaningfulCount(archive.social), "preview record")}</span>
          </footer>
        </>}
      </main>
    </div>
  </div>;
}
