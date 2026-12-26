import { Channel, invoke } from "@tauri-apps/api/core";
import type { ImportedArchive } from "./social-model";
import type { WorkspaceOperation } from "./workspace-operations";
import { requireUsableImport } from "./import-health";

export const importStages = {
  opening: "Opening ZIP…",
  verify: "Verifying ZIP",
  inventory: "Checking archive entries",
  organize: "Organizing documents",
  preview: "Reading preview",
} as const;

export interface ImportProgress {
  stage: keyof typeof importStages;
  percent: number;
}

interface ConnectedImport {
  archive: ImportedArchive;
  token: string;
}

export const legacyMediaHelp =
  "This older preview has no ZIP fingerprint. Back up the preview, then re-import the original ZIP to view photos.";

/** One instance per mounted profile. Only the archive can enter a snapshot. */
export class WorkspaceMedia {
  private current: string | null = null;
  private staged: string | null = null;

  constructor(private readonly call: typeof invoke = invoke) {}

  private close(token: string | null) {
    if (token) void this.call("close_media_source", { token }).catch(() => {});
  }

  private async read(path: string, operation: WorkspaceOperation, update?: (p: ImportProgress) => void) {
    operation.check();
    const jobId = await this.call<string>("reserve_import");
    const cancel = () => { void this.call("cancel_import", { jobId }).catch(() => {}); };
    operation.signal.addEventListener("abort", cancel, { once: true });
    let active = true;
    try {
      operation.check();
      const progress = update ? new Channel<ImportProgress>(value => {
        if (active && !operation.signal.aborted) update(value);
      }) : undefined;
      return await this.call<ConnectedImport>("read_profile_archive", { path, jobId, progress });
    } catch (cause) {
      // Includes cancellation while the reservation was in flight.
      cancel();
      throw cause;
    } finally {
      active = false;
      operation.signal.removeEventListener("abort", cancel);
    }
  }

  async stage(path: string, operation: WorkspaceOperation, update?: (p: ImportProgress) => void) {
    const { archive, token } = await this.read(path, operation, update);
    try {
      operation.check();
      const health = requireUsableImport(archive);
      this.discard();
      this.staged = token;
      return { archive, health };
    } catch (error) {
      this.close(token);
      throw error;
    }
  }

  accept() {
    if (!this.staged) throw new Error("Select the original ZIP again.");
    this.close(this.current);
    this.current = this.staged;
    this.staged = null;
    return this.current;
  }

  discard() {
    this.close(this.staged);
    this.staged = null;
  }

  async reconnect(path: string, expected: string | undefined, operation: WorkspaceOperation) {
    if (!expected) throw new Error(legacyMediaHelp);
    const token = await this.call<string>("open_media_source", { path, expected });
    try {
      operation.check();
    } catch (error) {
      this.close(token);
      throw error;
    }
    this.close(this.current);
    this.current = token;
    return token;
  }

  clear() {
    this.discard();
    this.close(this.current);
    this.current = null;
  }
}
