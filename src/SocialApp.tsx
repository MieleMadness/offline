import { lazy, Suspense, useEffect, useRef, useState } from "react";
import {TransferStatus, useTransfer} from "./components/TransferStatus";
import type {ReportTransfer} from "./transfer-progress";
import type { SelectedBackup } from "./workspace-file";
import { open, save } from "@tauri-apps/plugin-dialog";
import {
  Archive, ArchiveRestore, ArrowDownToLine, ArrowRight, CalendarDays, Check, Download,
  ChevronRight, FileArchive, FolderOpen, Image as ImageIcon, Info, LockKeyhole, Menu, LayoutDashboard,
  MessagesSquare, ScrollText, Search, ShieldCheck, X, type LucideIcon,
} from "lucide-react";
import { formatNumber, formatSize } from "./archive";
import { meaningfulCount, type ImportedArchive } from "./social-model";
import { validateFaceReferences, type FaceReference } from "./face-data";
import {FavoriteProvider} from "./components/Favorites";
import {validateFavorites, type Favorite} from "./favorites";
import Dashboard from "./components/Dashboard";
import { RecentContext, remember, type Visit } from "./recent";
import Feed from "./components/Feed";
import type {SearchBookmark} from "./saved-search";
import type {MessageBookmark} from "./saved-conversations";
import type {TimelineBookmark} from "./saved-timeline";
import Messages from "./components/Messages";
import Data from "./components/Data";
import Files from "./components/Files";
import HistoryBrowser from "./components/HistoryBrowser";
import { commitCatalogBackedChange, createProfile, persistProfileCatalog, profileOwnedValue, renameFamilyProfile, withoutFamilyProfile, safeActiveId, safeLoadProfiles, saveProfiles, setProfileOwnedValue, type FamilyProfile } from "./profiles";
import ProfilePicker from "./components/ProfilePicker";
import ManageProfiles from "./components/ManageProfiles";
import ImportSummary from "./components/ImportSummary";
import ImportReview from "./components/ImportReview";
import type { ImportHealth } from "./import-health";
import type { SaveIndex } from "./text-checkpoints";
import { HistoryStore } from "./history-store";
import { WorkspaceOperations, type WorkspaceOperation } from "./workspace-operations";
import QuickSearch from "./components/QuickSearch";
import Photos from "./components/Photos";
import { WorkspaceMedia, legacyMediaHelp, importStages, type ImportProgress } from "./workspace-media";
import VaultForm from "./components/VaultForm";
import { deriveKey, loadSnapshot, saveSnapshot, seal, unseal, type Snapshot } from "./vault";
import { openSavedArchive, recoveredProfileName, requireSessionPreviewConfirmation } from "./backup";
import { deleteSavedProfile } from "./recovery-stage";
import RestoreBackup from "./components/RestoreBackup";
import "./social.css";
const ThirdPartyLicenses = lazy(() => import("./components/ThirdPartyLicenses"));

type View = "dashboard" | "feed" | "messages" | "photos" | "data" | "files" | "search" | "history";
const navigation: { id: View; name: string; icon: LucideIcon }[] = [
  { id: "dashboard", name: "Dashboard", icon: LayoutDashboard },
  { id: "feed", name: "My timeline", icon: CalendarDays },
  { id: "messages", name: "Messages", icon: MessagesSquare },
  { id: "photos", name: "Photos & videos", icon: ImageIcon },
  { id: "data", name: "Your data", icon: ShieldCheck },
  { id: "files", name: "Archive files", icon: FileArchive },
  { id: "search", name: "Search library", icon: Search },
  { id: "history", name: "Saved history", icon: Archive },
];
const labels: Record<View, string> = {
  dashboard: "Dashboard", feed: "My timeline", messages: "Messages", photos: "Photos & videos", data: "Your data", files: "Archive files", search: "Search library", history: "Saved history",
};
const placeholders: Record<View, string> = {
  dashboard: "Search this profile", feed: "Search posts", messages: "Search people or messages", photos: "Search photos, videos or albums",
  data: "Search collected data", files: "Search filenames", search: "Search this profile", history: "Saved history",
};

export default function SocialApp() {
  const [profiles, setProfiles] = useState<FamilyProfile[]>(safeLoadProfiles);
  const [activeProfileId, setActiveProfileId] = useState<string>(() => safeActiveId(safeLoadProfiles()));
  // Content is memory-only in the preview; cross-profile indexes are not shared.
  const [archivesByProfile, setArchivesByProfile] = useState<Record<string, ImportedArchive>>({});
  const [restoring, setRestoring] = useState(false);
  const [managing, setManaging] = useState(false);
  const [generation, setGeneration] = useState(0);
  const [restoreNotice, setRestoreNotice] = useState("");
  const activeProfile = profiles.find((profile) => profile.id === activeProfileId);
  useEffect(() => { saveProfiles(profiles, activeProfileId); }, [profiles, activeProfileId]);

  function addFamilyProfile(name: string) {
    const profile = createProfile(profiles, name, () => crypto.randomUUID(), Date.now());
    const next = [...profiles, profile];
    // Do not present an owner identity that would disappear on restart.
    persistProfileCatalog(next, profile.id, undefined, profiles);
    setProfiles(next);
    setActiveProfileId(profile.id);
  }

  function renameProfile(id: string, newName: string) {
    const next = renameFamilyProfile(profiles, id, newName);
    persistProfileCatalog(next, activeProfileId, undefined, profiles);
    setProfiles(next);
  }

  async function removeProfile(id: string): Promise<void> {
    const next = withoutFamilyProfile(profiles, id, activeProfileId);
    // Persist the desired catalog before deletion and restore it if the
    // revision-checked IndexedDB transaction does not commit.
    await deleteSavedProfile(id, commit => commitCatalogBackedChange(profiles, activeProfileId,
      next.profiles, next.selectedId, commit));
    setArchivesByProfile(current => {
      const owned = { ...current };
      delete owned[id];
      return owned;
    });
    setProfiles(next.profiles);
    setActiveProfileId(next.selectedId);
    setGeneration(current => current + 1);
    setRestoreNotice("");
  }

  async function recoverBackup(
    backup: SelectedBackup, secret: string, confirmedPreview: ImportedArchive | null,
    signal: AbortSignal, report: ReportTransfer,
  ): Promise<void> {
    const owner = backup.profile;
    const known = profiles.find(p => p.id === owner.id);
    if (!known && profiles.length >= 20) throw new Error("This library already has 20 profiles.");
    const key = await deriveKey(secret, backup.snapshot.salt);
    signal.throwIfAborted();
    if (await loadSnapshot(owner.id)) {
      throw new Error("This profile already has an encrypted saved preview. Nothing was replaced.");
    }
    requireSessionPreviewConfirmation(profileOwnedValue(archivesByProfile, owner.id), confirmedPreview);
    const recoveredProfiles = known ? profiles : [...profiles, {
      ...owner, displayName: recoveredProfileName(owner, profiles),
    }];
    // Stage the catalog only after every part has authenticated.
    const {recoverWorkspaceFile} = await import("./workspace-file");
    await recoverWorkspaceFile(backup, key, commit =>
      commitCatalogBackedChange(profiles, activeProfileId, recoveredProfiles, owner.id, commit), signal, report);
    if (!known) setProfiles(recoveredProfiles);
    setArchivesByProfile(current => {
      const next = { ...current };
      delete next[owner.id];
      return next;
    });
    setRestoreNotice("Encrypted backup recovered. Enter the original PIN or passphrase to unlock it.");
    setGeneration(current => current + 1);
    setActiveProfileId(owner.id);
    setRestoring(false);
  }

  if (managing) return <ManageProfiles profiles={profiles} activeId={activeProfileId}
    onDone={() => setManaging(false)} onRename={renameProfile} onDelete={removeProfile}/>;
  if (restoring) return <RestoreBackup onCancel={() => setRestoring(false)} onRestore={recoverBackup}
    getSessionPreview={id => profileOwnedValue(archivesByProfile, id)}/>;

  return <Library key={activeProfileId + ":" + generation} profiles={profiles} activeProfile={activeProfile}
    sessionArchive={profileOwnedValue(archivesByProfile, activeProfileId)}
    onSessionArchive={archive => setArchivesByProfile(existing => {
      if (archive) return setProfileOwnedValue(existing, activeProfileId, archive);
      const copy = { ...existing };
      delete copy[activeProfileId];
      return copy;
    })}
    onChoose={setActiveProfileId} onCreate={addFamilyProfile}
    onOpenRestore={() => { setRestoreNotice(""); setRestoring(true); }}
    onOpenManage={() => { setRestoreNotice(""); setManaging(true); }}
    restoreNotice={restoreNotice} onDismissRestoreNotice={() => setRestoreNotice("")}/>;
}

// Switching owner unmounts decrypted content, search/filter state and the in-memory key together.
function Library({ profiles, activeProfile, sessionArchive, onSessionArchive, onChoose, onCreate,
  onOpenRestore, onOpenManage, restoreNotice, onDismissRestoreNotice }: {
  profiles: FamilyProfile[]; activeProfile?: FamilyProfile; sessionArchive: ImportedArchive | null;
  onSessionArchive: (value: ImportedArchive | null) => void;
  onChoose: (id: string) => void; onCreate: (name: string) => void;
  onOpenRestore: () => void; onOpenManage: () => void; restoreNotice: string; onDismissRestoreNotice: () => void;
}) {
  const activeProfileId = activeProfile?.id ?? "";
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [ready, setReady] = useState(false);
  const [unlocked, setUnlocked] = useState<{ key: CryptoKey; archive: ImportedArchive; indexDropped?: boolean } | null>(null);
  const [enrolling, setEnrolling] = useState(false);
  const operations = useRef(new WorkspaceOperations()).current;
  const workspaceLifetime = useRef({});
  const renderedLifetime = workspaceLifetime.current;
  const [vaultRefresh, setVaultRefresh] = useState(0);
  const locked = !!snapshot && !unlocked;
  const archive = ready ? (snapshot ? unlocked?.archive ?? null : sessionArchive) : null;
  const [view, setView] = useState<View>("dashboard");
  const [dashboardSaved, setDashboardSaved] = useState(false);
  const recent = useRef<Visit[]>([]);
  const [shortcuts, setShortcuts] = useState<Visit[]>([]);
  const [initial, setInitial] = useState<Visit>();
  function resetDashboard() {
    recent.current = [];
    setShortcuts([]);
    setInitial(undefined);
    setDashboardSaved(false);
    setView("dashboard");
    scrollRef.current?.scrollTo(0,0);
  }
  const [savedTimeline, setSavedTimeline] = useState(false);
  const [savedMessages, setSavedMessages] = useState(false);
  const [savedSearch,setSavedSearch] = useState(false);
  const [historyTarget, setHistoryTarget] = useState<TimelineBookmark | MessageBookmark | SearchBookmark>();
  const searchTarget = historyTarget && "filter" in historyTarget ? historyTarget : undefined;
  const messageTarget = historyTarget && "conversationId" in historyTarget ? historyTarget : undefined;
  const postTarget = historyTarget && "mediaOnly" in historyTarget ? historyTarget : undefined;
  const scrollRef = useRef<HTMLElement>(null);
  const showingSaved = !!snapshot && !!unlocked &&
    ((view === "feed" && savedTimeline) || (view === "messages" && savedMessages) || (view === "search" && savedSearch));
  const searchLabel = view === "dashboard" && dashboardSaved ? "Search saved library" : showingSaved
    ? (view === "search" ? "Search saved library" : view === "messages" ? "Search saved messages" : "Search saved posts") : placeholders[view];
  const [showLicenses, setShowLicenses] = useState(false);
  const media = useRef(new WorkspaceMedia()).current;
  const [sourceZip, setSourceZip] = useState<string | null>(null);
  const [pendingImport, setPendingImport] = useState<{
    archive: ImportedArchive; health: ImportHealth;
  } | null>(null);
  const [query, setQuery] = useState("");
  const [progress, setProgress] = useState<ImportProgress | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const backupTransfer = useTransfer();
  const [notice, setNotice] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    operations.activate();
    return () => { operations.dispose(); media.clear(); };
  }, [operations, media]);

  useEffect(() => {
    let current = true;
    if (!activeProfileId) { setReady(true); return; }
    setReady(false);
    loadSnapshot(activeProfileId).then(saved => {
      if (current) { setSnapshot(saved); setReady(true); }
    }).catch(() => {
      if (current) setError("Saved previews could not be opened. Reopen this profile to retry.");
    });
    return () => { current = false; };
  }, [activeProfileId, vaultRefresh]);

  const waiting = useRef(false);
  useEffect(() => {
    // The progress row takes its focused Cancel button with it. Never move focus the user has placed elsewhere.
    if (waiting.current && !progress && document.activeElement === document.body) scrollRef.current?.focus({preventScroll:true});
    waiting.current = !!progress;
  }, [progress]);

  function begin() {
    // Async children can retain callbacks from before a lock or replacement.
    if (renderedLifetime !== workspaceLifetime.current) return null;
    const operation = operations.begin();
    if (!operation) return null;
    setBusy(true);
    setError("");
    return operation;
  }
  function finish(operation: WorkspaceOperation) {
    if (operations.finish(operation)) setBusy(false);
  }
  function lock() {
    workspaceLifetime.current = {};
    operations.cancel();
    backupTransfer.clear();
    setProgress(null);
    media.clear();
    setBusy(false);
    setEnrolling(false);
    setPendingImport(null);
    setSourceZip(null);
    setUnlocked(null);
    setQuery("");
    setSavedTimeline(false); setSavedMessages(false); setSavedSearch(false); setHistoryTarget(undefined);
    resetDashboard();
    setError("");
    setNotice("");
    // A transaction may have committed just before cancellation. Reload its
    // actual revision before another unlock; never retain a stale credential.
    setReady(false);
    setVaultRefresh(value => value + 1);
  }

  async function submitPassphrase(password: string, credential: "passphrase" | "pin") {
    const operation = begin();
    if (!operation) return false;
    try {
      if (snapshot && !enrolling) {
        const current = await loadSnapshot(activeProfileId);
        operation.check();
        if (current?.revision !== snapshot.revision) {
          setSnapshot(current);
          throw new Error("The saved workspace changed. Retry with its current secret.");
        }
        const key = await deriveKey(password, snapshot.salt);
        operation.check();
        const decoded = await unseal(activeProfileId, snapshot, key);
        operation.check();
        const opened = openSavedArchive(decoded);
        setUnlocked({ key, ...opened });
        if (opened.indexDropped) {
          onDismissRestoreNotice();
          setNotice("The saved search index is damaged, so Offline is not using it. Your other saved content is open. Build the index again in Search library.");
        }
      } else {
        if (!archive || !safeLoadProfiles().some(p => p.id === activeProfileId)) {
          throw new Error("Profile preferences must be available before saving a preview.");
        }
        const salt = crypto.getRandomValues(new Uint8Array(16));
        const key = await deriveKey(password, salt);
        operation.check();
        let next: Snapshot;
        if (snapshot?.epoch && unlocked) {
          const history = await HistoryStore.open(activeProfileId, snapshot, unlocked.key, operation.signal);
          operation.check();
          next = await history.rotateCredentials(key, salt, credential);
        } else {
          next = { ...await seal(activeProfileId, archive, key, salt), credential };
          operation.check();
          await saveSnapshot(activeProfileId, next, snapshot?.revision ?? null, operation.signal,
            archive.textCheckpoint || archive.textIndex || archive.imageIndex ? { indexWrite: true } : undefined);
        }
        operation.check();
        setSnapshot(next);
        onSessionArchive(null);
        setEnrolling(false);
        lock();
      }
      return true;
    } catch {
      if (!operation.signal.aborted) setError(snapshot && !enrolling ? "Could not unlock this preview. Check the PIN or passphrase. A damaged copy also cannot be opened." :
        "The encrypted preview could not be saved. Your session preview is still open.");
      return false;
    } finally { finish(operation); }
  }

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (archive && searchRef.current && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        searchRef.current?.focus();
      }
      if (event.key === "Escape" && document.activeElement === searchRef.current) {
        setQuery("");
        searchRef.current?.blur();
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [archive]);

  function navigate(destination: View, target?: TimelineBookmark | MessageBookmark | SearchBookmark) {
    setInitial(undefined);
    if (destination === "dashboard") setShortcuts(recent.current);
    setView(destination);
    setHistoryTarget(target);
    scrollRef.current?.scrollTo(0,0);
    setQuery(destination !== "history" && target ? target.query : "");
    setMenuOpen(false);
  }

  function openDashboardItem(destination: View, saved: boolean, visit?: Visit) {
    navigate(destination, visit && "saved" in visit ? visit.saved : undefined);
    setInitial(visit);
    setQuery(visit?.query ?? "");
    if (destination === "feed") setSavedTimeline(saved);
    if (destination === "messages") setSavedMessages(saved);
    if (destination === "search") setSavedSearch(saved);
    scrollRef.current?.focus({preventScroll:true});
  }

  function cancelImport() {
    if (!progress) return;
    operations.cancel();
    setProgress(null);
    setBusy(false);
    setNotice(progress.connect ? "Connection cancelled. Your preview is unchanged." : "Import cancelled. Your preview is unchanged.");
  }

  async function importZip() {
    if (!ready || locked || enrolling || pendingImport) return;
    if (!activeProfile) {
      setError("Create a family profile before importing an archive.");
      return;
    }
    // This Library is keyed by owner ID. An unfinished selection is discarded
    // when the user switches family profiles; no parsed data is shared.
    const operation = begin();
    if (!operation) return;
    try {
      const selected = await open({
        multiple: false,
        directory: false,
        filters: [{ name: "ZIP archives", extensions: ["zip"] }],
      });
      operation.check();
      if (!selected || typeof selected !== "string") return;
      setNotice("");
      const { archive: imported, health } = await media.stage(selected, operation, setProgress);
      operation.check();
      if (archive) {
        // A second import must never silently overwrite a preview or encrypted vault.
        setPendingImport({archive: imported, health});
      } else {
        workspaceLifetime.current = {};
        onSessionArchive(imported);
        setSourceZip(media.accept());
        setSavedTimeline(false); setSavedMessages(false); setSavedSearch(false); setHistoryTarget(undefined);
        resetDashboard();
        setQuery("");
        if (health.status === "media-only") {
          setNotice("Only a media/file inventory was recognized. No posts, messages or account records were decoded.");
        }
      }
    } catch (cause) {
      if (!operation.signal.aborted) setError(typeof cause === "string" ? cause :
        cause instanceof Error ? cause.message :
        "Offline couldn't open this ZIP. Check the file and try again.");
    } finally {
      if (!operation.signal.aborted) setProgress(null);
      finish(operation);
    }
  }

  async function confirmReplacement() {
    if (!pendingImport || !archive || locked || enrolling || !activeProfile) return;
    const operation = begin();
    if (!operation) return;
    try {
      const staged = pendingImport;
      if (snapshot) {
        if (!unlocked) throw new Error("Unlock the saved profile before replacing its preview.");
        const next = { ...await seal(activeProfileId, staged.archive, unlocked.key, snapshot.salt),
          credential: snapshot.credential };
        // Compare the previous revision in the same IndexedDB transaction.
        operation.check();
        await saveSnapshot(activeProfileId, next, snapshot.revision, operation.signal);
        operation.check();
        setSnapshot(next);
        setUnlocked({ key: unlocked.key, archive: staged.archive });
      } else {
        onSessionArchive(staged.archive);
      }
      workspaceLifetime.current = {};
      setSourceZip(media.accept());
      setSavedTimeline(false); setSavedMessages(false); setSavedSearch(false); setHistoryTarget(undefined);
      resetDashboard();
      setQuery("");
      setPendingImport(null);
      setNotice(staged.health.status === "media-only"
        ? "Preview replaced with a media-only inventory. The previous preview is no longer available here."
        : "Preview replaced. Your original ZIP files were not changed.");
    } catch (cause) {
      if (!operation.signal.aborted) setError(cause instanceof Error ? cause.message :
        "The import could not be saved. Your original preview was not changed.");
    } finally { finish(operation); }
  }

  async function connectOriginalZip(): Promise<string | null> {
    if (!archive || locked || enrolling || pendingImport) return null;
    if (sourceZip) return sourceZip;
    const operation = begin();
    if (!operation) return null;
    try {
      if (!archive.sourceSha256) throw new Error(legacyMediaHelp);
      const selected = await open({
        multiple: false, directory: false,
        filters: [{ name: "Original ZIP archive", extensions: ["zip"] }],
      });
      operation.check();
      if (typeof selected !== "string") return null;
      setNotice("");
      const token = await media.reconnect(selected, archive.sourceSha256, operation, setProgress);
      operation.check();
      setSourceZip(token);
      setNotice("Original ZIP verified. Photos are connected for this session.");
      return token;
    } catch (cause) {
      if (!operation.signal.aborted) {
        setNotice("");
        setError(cause instanceof Error ? cause.message :
          typeof cause === "string" ? cause : "Could not connect the original ZIP.");
      }
      return null;
    } finally {
      if (!operation.signal.aborted) setProgress(null);
      finish(operation);
    }
  }

  async function exportBackup() {
    if (!snapshot || !unlocked || !activeProfile || enrolling) return;
    const operation = begin();
    if (!operation) return;
    let transfer: ReturnType<typeof backupTransfer.start> | undefined;
    try {
      const suggested = activeProfile.displayName.replace(/[^a-z0-9_-]+/gi, "-").slice(0, 40) || "family";
      const target = await save({
        title: "Save encrypted Offline backup",
        defaultPath: suggested + "-offline-backup.offlinevault",
        filters: [{ name: "Offline encrypted backups", extensions: ["offlinevault"] }],
      });
      operation.check();
      if (typeof target !== "string") return;
      setNotice("");
      onDismissRestoreNotice();
      transfer = backupTransfer.start("Preparing backup…");
      const {exportWorkspaceFile} = await import("./workspace-file");
      operation.check();
      let saved = snapshot;
      if (unlocked.indexDropped) {
        // Restore refuses a damaged index. Save the open copy without it first,
        // or this backup could never be restored.
        saved = {...await seal(activeProfileId, unlocked.archive, unlocked.key, snapshot.salt, snapshot.epoch),
          credential: snapshot.credential};
        operation.check();
        await saveSnapshot(activeProfileId, saved, snapshot.revision, operation.signal);
        operation.check();
        setSnapshot(saved);
        setUnlocked({key: unlocked.key, archive: unlocked.archive});
      }
      await exportWorkspaceFile(target, activeProfile, saved, unlocked.key,
        AbortSignal.any([operation.signal,transfer.signal]), transfer.report);
      if (!operation.signal.aborted) {
        setNotice("Encrypted backup created. Keep the file and its unlock secret in separate safe places.");
      }
    } catch (cause) {
      if (!operation.signal.aborted && transfer?.signal.aborted) {
        setNotice("Backup canceled. No new backup was saved.");
      } else if (!operation.signal.aborted) {
        setError(typeof cause === "string" ? cause : cause instanceof Error ? cause.message :
          "Could not create this backup. Your saved preview was not changed.");
      }
    } finally {
      transfer?.finish();
      finish(operation);
    }
  }

  function createIndexWriter(): SaveIndex {
    // One writer per build. Each commit advances only its own expected revision.
    // Concurrent profile changes are still rejected by the vault transaction.
    let previous = snapshot;
    return async nextArchive => {
      if (!archive || !activeProfile || locked || enrolling || pendingImport ||
          archive.sourceSha256 !== nextArchive.sourceSha256 || archive.social !== nextArchive.social) {
        throw new Error("Reopen the current workspace before saving this index.");
      }
      const operation = begin();
      if (!operation) throw new Error("Finish the current profile operation before saving the search index.");
      try {
        if (!previous) {
          onSessionArchive(nextArchive);
          return;
        }
        if (!unlocked) throw new Error("Unlock this saved profile to protect its search index.");
        const next: Snapshot = {
          ...await seal(activeProfileId, nextArchive, unlocked.key, previous.salt, previous.epoch),
          credential: previous.credential,
        };
        operation.check();
        await saveSnapshot(activeProfileId, next, previous.revision, operation.signal, { indexWrite: true });
        operation.check();
        previous = next;
        setSnapshot(next);
        setUnlocked({ key: unlocked.key, archive: nextArchive });
      } finally { finish(operation); }
    };
  }

  async function saveFavorites(items:Favorite[]) {
    if (!archive?.sourceSha256 || !snapshot || !unlocked || locked || enrolling || pendingImport) return;
    const operation = begin();
    if (!operation) return;
    try {
      if (items.length > 500) throw new Error("This profile has 500 favorites. Remove one before adding another.");
      const favorites = {sourceSha256:archive.sourceSha256, items};
      validateFavorites(favorites,archive);
      const nextArchive = {...archive,favorites};
      const next = {...await seal(activeProfileId,nextArchive,unlocked.key,snapshot.salt,snapshot.epoch),
        credential:snapshot.credential};
      operation.check();
      await saveSnapshot(activeProfileId,next,snapshot.revision,operation.signal);
      operation.check();
      // A new vault revision remounts the authenticated history reader.
      const current = recent.current[0];
      if (current && current.view === view && (current.view === "feed" || current.view === "messages")
        && current.saved && current.query === query) setHistoryTarget(current.saved);
      setSnapshot(next);
      setUnlocked({key:unlocked.key,archive:nextArchive});
    } catch (cause) {
      if (!operation.signal.aborted) setError(cause instanceof Error ? cause.message : "Could not update favorites. Try again.");
    } finally { finish(operation); }
  }

  async function saveFaceReferences(references: FaceReference[]) {
    if (!archive || !snapshot || !unlocked || locked || enrolling) {
      throw new Error("Unlock this workspace before saving a face reference.");
    }
    const operation = begin();
    if (!operation) throw new Error("Finish the current profile operation before saving a face reference.");
    try {
      validateFaceReferences(references, archive.sourceSha256);
      const nextArchive = {...archive, faceReferences: references};
      const next = {...await seal(activeProfileId, nextArchive, unlocked.key, snapshot.salt, snapshot.epoch),
        credential: snapshot.credential};
      operation.check();
      await saveSnapshot(activeProfileId, next, snapshot.revision, operation.signal);
      operation.check();
      setSnapshot(next); setUnlocked({key: unlocked.key, archive: nextArchive});
    } finally { finish(operation); }
  }

  const importLabel = busy ? "Reading…" : locked ? "Preview locked" : unlocked ? "Replace saved preview" :
    activeProfile ? "Import for " + activeProfile.displayName : "Create a profile first";
  const counts: Record<View, number> = {
    dashboard: 0,
    feed: archive?.social.posts.length ?? 0,
    messages: archive?.social.conversations.length ?? 0,
    photos: 0,
    data: archive?.social.dataCategories.length ?? 0,
    files: archive?.report.totalFiles ?? 0,
    search: archive ? meaningfulCount(archive.social) : 0,
    history: 0,
  };

  return <div className="soc-shell">
    <aside className={"soc-sidebar " + (menuOpen ? "mobile-open" : "")}>
      <div className="soc-brand"><div className="soc-brand-logo"><Archive size={22} aria-hidden="true"/></div>
        <span><strong>offline<span>.</span></strong><small>YOUR DIGITAL HISTORY</small></span>
      </div>
      <ProfilePicker profiles={profiles} activeId={activeProfileId} disabled={busy}
        onChoose={id => { if (!operations.busy) onChoose(id); }} onCreate={name => { if (!operations.busy) onCreate(name); }}
        onManage={() => { if (!operations.busy) onOpenManage(); }}/>
      <div className="soc-side-label">YOUR LIBRARY</div>
      <nav className="soc-nav" aria-label="Archive sections">
        {navigation.map(({ id, name, icon: Icon }) => <button key={id}
          type="button" className={"soc-nav-item " + (view === id ? "active" : "")}
          disabled={!archive || id === "history" && (!snapshot || !unlocked)} onClick={() => navigate(id)}
          title={id === "history" && (!snapshot || !unlocked) ? "Unlock an encrypted saved workspace to browse its history" : undefined}
          aria-current={archive && view === id ? "page" : undefined}>
          <Icon size={19} aria-hidden="true"/><span>{name}</span>
          {archive && !(view === "dashboard" && dashboardSaved) && id !== "dashboard" && id !== "history" && !(id === "feed" && savedTimeline) && !(id === "messages" && savedMessages) &&
            id !== "photos" && !(id === "search" && savedSearch) && <small>{formatNumber(counts[id])}</small>}
        </button>)}
      </nav>
      <div className="soc-sidebar-bottom">
        {archive && <div className="soc-archive-identity"><FileArchive size={18} aria-hidden="true"/>
          <span><strong title={archive.report.archiveName}>{archive.report.archiveName}</strong>
            <small>{formatNumber(archive.report.totalFiles)} files · {formatSize(archive.report.totalUncompressedBytes)}</small></span>
        </div>}
        <div className="soc-private"><LockKeyhole size={17} aria-hidden="true"/>
          <span><strong>Local archive preview</strong><small>{snapshot ? "Saved preview is encrypted." : "Session preview · no passphrase."}</small></span>
        </div>
        <button type="button" className="soc-restore-nav" disabled={busy}
          onClick={onOpenRestore}><ArchiveRestore size={17} aria-hidden="true"/> Restore encrypted backup</button>
        <button className="soc-license-link" type="button" onClick={() => setShowLicenses(true)}><ScrollText size={15} aria-hidden="true"/> Open-source model licenses</button>
        <span className="soc-version">Offline v0.44.0 · Development preview</span>
      </div>
    </aside>
    <div className="soc-main">
      <header className="soc-topbar">
        <div className="soc-crumb">
          <button type="button" className="soc-mobile-trigger" aria-label="Toggle navigation"
            onClick={() => setMenuOpen(!menuOpen)}><Menu size={20}/></button>
          <span>My archive</span><ChevronRight size={15} aria-hidden="true"/>
          <strong>{activeProfile ? activeProfile.displayName + " · " + labels[view] : "Family library"}</strong>
        </div>
        <div className="soc-top-controls">
          {archive && view !== "history" && <label className="soc-top-search">
            <Search size={17} aria-hidden="true"/><span className="sr-only">{searchLabel}</span>
            <input ref={searchRef} type="search" placeholder={searchLabel}
              value={query} onChange={event => {
                if (view === "dashboard") {
                  navigate("search");
                  setSavedSearch(dashboardSaved);
                }
                setQuery(event.target.value);
                if (showingSaved) scrollRef.current?.scrollTo(0,0);
              }}/>
            <kbd>Ctrl K</kbd>
          </label>}
          {archive && view !== "history" && view !== "photos" && !sourceZip && !pendingImport && <button type="button" className="soc-vault-action" disabled={busy || enrolling}
            onClick={connectOriginalZip}><ImageIcon size={16} aria-hidden="true"/> Connect media</button>}
          {unlocked && <button type="button" className="soc-vault-action" disabled={busy || enrolling}
            onClick={exportBackup}><Download size={16} aria-hidden="true"/> Backup</button>}
          {unlocked && view !== "history" && !showingSaved && <button type="button" className="soc-vault-action" disabled={busy || enrolling}
            onClick={() => setEnrolling(true)}>Change PIN or passphrase</button>}
          {(archive || snapshot && busy) && <button type="button" className="soc-vault-action" disabled={!snapshot && (busy || enrolling)}
            onClick={snapshot ? lock : () => setEnrolling(true)}>{snapshot ? unlocked ? "Lock preview" : "Cancel unlock" : "Save encrypted copy"}</button>}
          {view !== "history" && !showingSaved && <button type="button" className="soc-import" onClick={importZip}
            aria-label={importLabel}
            disabled={busy || !activeProfile || !ready || locked || enrolling || !!pendingImport}>
            <ArrowDownToLine size={17} aria-hidden="true"/>
            <span>{importLabel}</span>
          </button>}
        </div>
      </header>
      {backupTransfer.status && <TransferStatus status={backupTransfer.status} action="backup" cancel={backupTransfer.cancel}/>}
      {progress && <div className="soc-import-progress">
        <span role="status">{importStages[progress.stage]}</span>
        <progress aria-label={importStages[progress.stage]} max={100}
          value={progress.percent}/>
        <span aria-hidden="true">{progress.percent === undefined ? "" : progress.percent + "%"}</span>
        <button type="button" className="soc-vault-action" onClick={cancelImport}>{progress.connect ? "Cancel connection" : "Cancel import"}</button>
      </div>}
      {error && <div className="soc-error" role="alert"><Info size={19} aria-hidden="true"/>
        <span>{error}</span><button type="button" aria-label="Dismiss error" onClick={() => setError("")}><X size={18}/></button>
      </div>}
      {(notice || restoreNotice) && <div className="soc-success" role="status">
        <Check size={17} aria-hidden="true"/><span>{restoreNotice || notice}</span>
        <button type="button" aria-label="Dismiss notice"
          onClick={() => { setNotice(""); onDismissRestoreNotice(); }}><X size={16}/></button>
      </div>}
      <main ref={scrollRef} className="soc-scroll" tabIndex={-1}>
        {pendingImport && archive ? <ImportReview candidate={pendingImport.archive}
          assessment={pendingImport.health} previous={archive}
          hasSavedCopy={!!snapshot} ownerName={activeProfile?.displayName ?? "Family member"}
          busy={busy} onKeep={() => { media.discard(); setPendingImport(null); }} onReplace={confirmReplacement}/> :
        !ready ? <p className="soc-soft-caption" role="status">{error ? "Preview unavailable" : "Opening profile…"}</p> :
          locked || enrolling ? <VaultForm key={locked ? "unlock" : "save"} locked={locked} busy={busy} credential={snapshot?.credential ?? "passphrase"}
            onSubmit={submitPassphrase} onCancel={enrolling ? () => setEnrolling(false) : undefined}/> :
          !archive ? <div className="soc-welcome"><div className="soc-welcome-inner">
          <div className="soc-welcome-symbol"><Archive size={27} aria-hidden="true"/></div>
          <h1>{activeProfile ? "Every memory has a place" : "Every story starts somewhere"}<span>.</span></h1>
          <p>{activeProfile
            ? "Welcome to " + activeProfile.displayName + "'s library. Bring a Facebook download to life with a familiar timeline, conversations and account activity."
            : "Create the first family profile using the sidebar. Each person will have their own archive view—no accounts or cloud upload required."}</p>
          <button type="button" className="soc-primary" onClick={importZip} disabled={busy || !activeProfile}>
            <FolderOpen size={19} aria-hidden="true"/>{busy ? "Reading archive…" : "Choose your Facebook ZIP"}
            <ArrowRight size={17} aria-hidden="true"/>
          </button>
          <div className="soc-welcome-facts">
            <span><Check size={15} aria-hidden="true"/> No Facebook login</span>
            <span><Check size={15} aria-hidden="true"/> No upload</span>
            <span><Check size={15} aria-hidden="true"/> Read-only source</span>
          </div>
          <div className="soc-welcome-tiles">
            <div><CalendarDays size={22} aria-hidden="true"/><strong>Your timeline</strong><span>Posts by date</span></div>
            <div><MessagesSquare size={22} aria-hidden="true"/><strong>Messages</strong><span>People & conversations</span></div>
            <div><ShieldCheck size={22} aria-hidden="true"/><strong>Your data</strong><span>See your export</span></div>
          </div>
          <p className="soc-preview-limit">Preview supports recognized Facebook HTML and JSON post, message and selected account-data layouts. Use Save encrypted copy after importing to keep a passphrase-protected preview. Connect the original ZIP for photos, videos up to 4 GiB and recognized albums.</p>
        </div></div> : <FavoriteProvider value={snapshot && unlocked && archive.sourceSha256 ? {archive,busy,save:saveFavorites} : null}><RecentContext.Provider value={{initial, record:visit => {
          if (renderedLifetime === workspaceLifetime.current) recent.current = remember(recent.current,visit);
        }}}>
          {view === "dashboard" && activeProfile && <Dashboard archive={archive} profile={activeProfile}
            sourceZip={sourceZip} recent={shortcuts} onClear={()=>{recent.current = []; setShortcuts([]);}}
            workspace={snapshot && unlocked ? {owner:activeProfileId, snapshot, workspaceKey:unlocked.key} : undefined}
            saved={dashboardSaved} onChange={setDashboardSaved} onOpen={openDashboardItem}/>}
          {view !== "dashboard" && view !== "history" && !showingSaved && <ImportSummary archive={archive} ownerName={activeProfile?.displayName ?? "Family member"}/>}
          {view === "feed" && <Feed archive={archive} query={query} sourceZip={sourceZip}
            saved={showingSaved} workspace={snapshot && unlocked ? {owner: activeProfileId, snapshot, workspaceKey: unlocked.key} : undefined}
            onChange={saved => {
              if (saved === savedTimeline) return;
              setInitial(undefined); setSavedTimeline(saved); setHistoryTarget(undefined); setQuery(""); scrollRef.current?.scrollTo(0,0);
            }}
            initialPost={postTarget} onHistory={position => navigate("history",position)}/>}
          {view === "messages" && <Messages archive={archive} query={query} sourceZip={sourceZip}
            history={snapshot && unlocked ? {
              owner:activeProfileId, snapshot, workspaceKey:unlocked.key, saved:savedMessages, initialMessage:messageTarget,
              onChange:saved=>{
                if (saved === savedMessages) return;
                setInitial(undefined); setSavedMessages(saved); setHistoryTarget(undefined); setQuery(""); scrollRef.current?.scrollTo(0,0);
              },
              clearQuery:()=>setQuery(""), onHistory:position=>navigate("history",position),
            } : undefined}/>}
          {view === "photos" && <Photos report={archive.report} query={query} sourceToken={sourceZip}
            onConnect={connectOriginalZip} busy={busy} sourceSha256={archive.sourceSha256}
            protectedWorkspace={!!snapshot && !!unlocked} faceReferences={archive.faceReferences ?? []}
            onSaveFaces={saveFaceReferences}/>}
          {view === "data" && <Data archive={archive} query={query}/>}
          {view === "files" && <Files report={archive.report} query={query}/>}
          {view === "search" && <QuickSearch onConnect={connectOriginalZip} archive={archive} query={query} sourceZip={sourceZip}
            protectedPreview={!!snapshot} createIndexWriter={createIndexWriter}
            history={snapshot && unlocked ? {
              owner:activeProfileId, snapshot, workspaceKey:unlocked.key, saved:savedSearch, initialSearch:searchTarget,
              onChange:saved=>{
                if (saved === savedSearch) return;
                setInitial(undefined); setSavedSearch(saved); setHistoryTarget(undefined); scrollRef.current?.scrollTo(0,0);
                if (!saved) setQuery("");
                searchRef.current?.focus();
              },
              onHistory:position=>navigate("history",position),
            } : undefined}/>}
          {view === "history" && snapshot && unlocked && <HistoryBrowser key={snapshot.revision}
            owner={activeProfileId} snapshot={snapshot} workspaceKey={unlocked.key} sourceSha256={archive.sourceSha256}
            begin={begin} finish={finish} initialRow={historyTarget} fromMessage={!!messageTarget} fromSearch={!!searchTarget}
            onSearch={() => { navigate("search",searchTarget); setSavedSearch(true); }}
            onTimeline={() => { navigate("feed",postTarget); setSavedTimeline(true); }}
            onMessages={() => { navigate("messages",messageTarget); setSavedMessages(true); }}/>}
          <footer className="soc-bottom-status"><span><LockKeyhole size={13} aria-hidden="true"/> Files stay on this device</span>
            {view !== "dashboard" && !showingSaved && <span>{formatNumber(archive.social.filesRead)} HTML/JSON files · {formatNumber(meaningfulCount(archive.social))} preview records</span>}
          </footer>
        </RecentContext.Provider></FavoriteProvider>}
      </main>
    </div>
    {showLicenses && <Suspense fallback={<div role="status">Opening offline license details…</div>}>
      <ThirdPartyLicenses onClose={() => setShowLicenses(false)}/>
    </Suspense>}
  </div>;
}
