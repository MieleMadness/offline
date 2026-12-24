/** Local family profiles: organizational separation, NOT authentication or encryption. */
export const PROFILE_STORAGE_KEY = "offline.familyProfiles.v1";
export const ACTIVE_PROFILE_KEY = "offline.activeFamilyProfile.v1";

export const PROFILE_COLORS = ["#3B748B", "#856AA7", "#B66755", "#96712D", "#31735A"] as const;
export type ProfileColor = (typeof PROFILE_COLORS)[number];

export interface FamilyProfile {
  id: string;
  displayName: string;
  accent: ProfileColor;
  createdAt: number;
}

export function cleanProfileName(input: string): string {
  return input.trim().replace(/\s+/g, " ").slice(0, 50);
}

export function deserializeProfiles(raw: string | null): FamilyProfile[] {
  if (!raw) return [];
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    const result: FamilyProfile[] = [];
    const seenIds = new Set<string>();
    for (const item of value.slice(0, 30)) {
      if (!item || typeof item !== "object") continue;
      const v = item as Record<string, unknown>;
      if (
        typeof v.id !== "string" ||
        typeof v.displayName !== "string" ||
        !/^[A-Za-z0-9-]{8,100}$/.test(v.id) ||
        typeof v.createdAt !== "number" || !Number.isFinite(v.createdAt) ||
        !PROFILE_COLORS.some((color) => color === v.accent) ||
        seenIds.has(v.id)
      ) continue;
      const name = cleanProfileName(v.displayName);
      if (!name) continue;
      seenIds.add(v.id);
      result.push({ id: v.id, displayName: name, accent: v.accent as ProfileColor, createdAt: v.createdAt });
    }
    return result;
  } catch {
    return [];
  }
}

export function createProfile(
  existing: readonly FamilyProfile[],
  input: string,
  generateId: () => string,
  now: number,
): FamilyProfile {
  const name = cleanProfileName(input);
  if (!name) throw new Error("Enter a name for this family profile.");
  if (existing.length >= 20) throw new Error("This preview supports up to 20 family profiles.");
  if (existing.some((p) => p.displayName.toLocaleLowerCase() === name.toLocaleLowerCase())) {
    throw new Error("A profile with that name already exists. Choose a unique name.");
  }
  const id = generateId();
  if (!id || existing.some((p) => p.id === id)) throw new Error("Could not create a unique profile ID.");
  return {
    id, displayName: name, createdAt: now,
    accent: PROFILE_COLORS[existing.length % PROFILE_COLORS.length]!,
  };
}

export function safeLoadProfiles(): FamilyProfile[] {
  try { return deserializeProfiles(window.localStorage.getItem(PROFILE_STORAGE_KEY)); }
  catch { return []; }
}

export function safeActiveId(profiles: readonly FamilyProfile[]): string {
  try {
    const preferred = window.localStorage.getItem(ACTIVE_PROFILE_KEY);
    return profiles.some((p) => p.id === preferred) ? preferred! : (profiles[0]?.id ?? "");
  } catch {
    return profiles[0]?.id ?? "";
  }
}

function existingCatalogIsValid(raw: string | null): boolean {
  if (raw === null) return true;
  try {
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value) && deserializeProfiles(raw).length === value.length;
  } catch { return false; }
}

/** Tell a list that was never written, or was lost, from one that cannot be trusted. */
export function catalogState(): "missing" | "valid" | "unusable" {
  try {
    const raw = window.localStorage.getItem(PROFILE_STORAGE_KEY);
    return raw === null ? "missing" : existingCatalogIsValid(raw) ? "valid" : "unusable";
  } catch { return "unusable"; }
}

export function sameProfile(a: FamilyProfile, b: FamilyProfile): boolean {
  return a.id === b.id && a.displayName === b.displayName &&
    a.createdAt === b.createdAt && a.accent === b.accent;
}

function matchesCatalog(raw: string | null, expected: readonly FamilyProfile[]) {
  const saved = deserializeProfiles(raw);
  return saved.length === expected.length && saved.every((p, i) => sameProfile(p, expected[i]!));
}

/**
 * Best-effort active profile preference persistence.
 * Never rewrite a corrupt owner catalog on mount, even when it parses as an
 * empty/partial list; the vault may still contain ciphertext for those IDs.
 * Security-sensitive changes use persistProfileCatalog instead.
 */
export function saveProfiles(
  profiles: readonly FamilyProfile[], selectedId: string, storage?: ProfileCatalogStorage,
): boolean {
  try {
    const store = storage ?? window.localStorage;
    const raw = store.getItem(PROFILE_STORAGE_KEY);
    if (!existingCatalogIsValid(raw) || !matchesCatalog(raw, profiles)) return false;
    if (selectedId && !profiles.some(profile => profile.id === selectedId)) return false;
    store.setItem(ACTIVE_PROFILE_KEY, selectedId);
    return store.getItem(ACTIVE_PROFILE_KEY) === selectedId;
  } catch {
    // A selection can remain usable for this session without pretending a
    // persistent encrypted owner identity was committed.
    return false;
  }
}

/**
 * Protected profile operations must prove that the owner ID is durably mapped
 * before writing or deleting an encrypted IndexedDB snapshot.
 *
 * localStorage is separate from IndexedDB, so this is a verified write with
 * best-effort rollback, NOT a multi-store ACID transaction. Keep both copies
 * of an encrypted backup until a recovered profile has been reopened.
 */
export type ProfileCatalogStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function persistProfileCatalog(
  profiles: readonly FamilyProfile[], selectedId: string, storage?: ProfileCatalogStorage,
  expected?: readonly FamilyProfile[],
): void {
  if (selectedId && !profiles.some(profile => profile.id === selectedId)) {
    throw new Error("The selected family member is not present in this library.");
  }
  if (profiles.length > 20 || deserializeProfiles(JSON.stringify(profiles)).length !== profiles.length) {
    throw new Error("The family profile list is invalid and was not saved.");
  }
  let store: ProfileCatalogStorage;
  try { store = storage ?? window.localStorage; }
  catch { throw new Error("Family profile storage is blocked. No saved preview was changed."); }

  const next = JSON.stringify(profiles);
  let before: string | null;
  let previousSelected: string | null;
  try {
    before = store.getItem(PROFILE_STORAGE_KEY);
    previousSelected = store.getItem(ACTIVE_PROFILE_KEY);
  } catch {
    throw new Error("Family profile storage could not be read. No saved preview was changed.");
  }

  // Treat a previously corrupt catalog as a recovery issue, not a blank library:
  // silently overwriting it could strand ciphertext belonging to another owner.
  if (!existingCatalogIsValid(before)) {
    throw new Error("The saved family profile catalog is damaged. Export/recover your saved previews before changing profiles.");
  }

  if (expected && !matchesCatalog(before, expected)) {
    throw new Error("Family profiles changed in another window. Reopen Offline before editing profiles.");
  }

  try {
    store.setItem(PROFILE_STORAGE_KEY, next);
    store.setItem(ACTIVE_PROFILE_KEY, selectedId);
    if (store.getItem(PROFILE_STORAGE_KEY) !== next ||
        store.getItem(ACTIVE_PROFILE_KEY) !== selectedId) {
      throw new Error("Profile catalog readback did not match.");
    }
  } catch {
    let rolledBack = false;
    try {
      const current = store.getItem(PROFILE_STORAGE_KEY);
      const selected = store.getItem(ACTIVE_PROFILE_KEY);
      if ((current !== before && current !== next) ||
          (selected !== previousSelected && selected !== selectedId)) {
        throw new Error("Family settings changed during the save.");
      }
      if (before === null) store.removeItem(PROFILE_STORAGE_KEY);
      else store.setItem(PROFILE_STORAGE_KEY, before);
      if (previousSelected === null) store.removeItem(ACTIVE_PROFILE_KEY);
      else store.setItem(ACTIVE_PROFILE_KEY, previousSelected);
      rolledBack = store.getItem(PROFILE_STORAGE_KEY) === before &&
        store.getItem(ACTIVE_PROFILE_KEY) === previousSelected;
    } catch { /* Storage may be unavailable altogether. */ }
    throw new Error(rolledBack
      ? "The family profile catalog could not be saved. Previous settings were restored; no encrypted preview was changed."
      : "Family profile storage failed and may be inconsistent. Do not close Offline; keep your original ZIPs and encrypted backups.");
  }
}

/**
 * Stages the family catalog before an IndexedDB vault operation. The operation
 * must resolve only after its transaction commits; on rejection, restore the
 * old catalog. This is compensation, not an atomic cross-storage transaction.
 */
export async function commitCatalogBackedChange(
  before: readonly FamilyProfile[], beforeSelected: string,
  next: readonly FamilyProfile[], nextSelected: string,
  commit: () => Promise<void>, storage?: ProfileCatalogStorage,
): Promise<void> {
  persistProfileCatalog(next, nextSelected, storage, before);
  try {
    await commit();
  } catch (cause) {
    try { persistProfileCatalog(before, beforeSelected, storage, next); }
    catch {
      throw new Error("The encrypted operation did not complete, but family profile settings could not be restored. Keep your original ZIPs and backups and reopen Offline.");
    }
    throw cause;
  }
}

/** Read only the value explicitly owned by a profile; never fall back to inherited object keys. */
export function profileOwnedValue<T>(data: Readonly<Record<string, T>>, id: string): T | null {
  return Object.prototype.hasOwnProperty.call(data, id) ? (data[id] ?? null) : null;
}

/** Persist a new in-session value under exactly one owner, leaving other owners unchanged. */
export function setProfileOwnedValue<T>(
  data: Readonly<Record<string, T>>,
  id: string,
  value: T,
): Record<string, T> {
  if (!id || !/^[A-Za-z0-9-]{8,100}$/.test(id)) throw new Error("Invalid family profile ID.");
  return { ...data, [id]: value };
}

/** Renaming keeps the immutable owner ID, so encrypted snapshots and source records stay bound. */
export function renameFamilyProfile(
  profiles: readonly FamilyProfile[], ownerId: string, input: string,
): FamilyProfile[] {
  const index = profiles.findIndex(p => p.id === ownerId);
  if (index < 0) throw new Error("This family profile no longer exists.");
  const name = cleanProfileName(input);
  if (!name) throw new Error("Enter a name for this profile.");
  if (profiles.some(p => p.id !== ownerId && p.displayName.toLocaleLowerCase() === name.toLocaleLowerCase())) {
    throw new Error("Another family member already uses this name.");
  }
  return profiles.map(p => p.id === ownerId ? { ...p, displayName: name } : p);
}

/** The storage layer handles encrypted snapshot deletion before calling this pure function. */
export function withoutFamilyProfile(
  profiles: readonly FamilyProfile[], ownerId: string, selectedId: string,
): { profiles: FamilyProfile[]; selectedId: string } {
  if (!profiles.some(p => p.id === ownerId)) throw new Error("This profile no longer exists.");
  const remaining = profiles.filter(p => p.id !== ownerId);
  return {
    profiles: remaining,
    selectedId: selectedId === ownerId ? remaining[0]?.id ?? "" : selectedId,
  };
}
