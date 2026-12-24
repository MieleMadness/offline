import { Channel, invoke } from "@tauri-apps/api/core";
import type { ImportedArchive } from "./social-model";
import type { WorkspaceOperation } from "./workspace-operations";
import { requireUsableImport } from "./import-health";
import { abortable } from "./history-source";

export const importStages = {
  open: "Opening ZIP. Archives with many files can take several seconds.",
  verify: "Verifying ZIP",
  inventory: "Checking archive entries",
  organize: "Organizing documents",
  preview: "Reading preview",
} as const;

export interface ImportProgress {
  stage: keyof typeof importStages;
  /** Absent while the length of the stage is unknown. */
  percent?: number;
  /** Set when reconnecting a saved preview instead of importing. */
  connect?: boolean;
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

  private async run<T>(command: string, args: Record<string, unknown>, operation: WorkspaceOperation,
    update: ((p: ImportProgress) => void) | undefined, tokenOf: (result: T) => string) {
    operation.check();
    // Native progress starts only after Windows returns from the open.
    update?.({ stage: "open" });
    const jobId = await this.call<string>("reserve_import");
    const cancel = () => { void this.call("cancel_import", { jobId }).catch(() => {}); };
    operation.signal.addEventListener("abort", cancel, { once: true });
    let active = true;
    try {
      operation.check();
      const progress = update ? new Channel<ImportProgress>(value => {
        if (active && !operation.signal.aborted) update(value.stage === "organize" ? { stage: "organize" } : value);
      }) : undefined;
      return await abortable(operation.signal, this.call<T>(command, { ...args, jobId, progress }),
        result => this.close(tokenOf(result)));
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
    const { archive, token } = await this.run<ConnectedImport>("read_profile_archive", { path }, operation, update, result => result.token);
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

  async reconnect(path: string, expected: string | undefined, operation: WorkspaceOperation,
    update?: (p: ImportProgress) => void) {
    if (!expected) throw new Error(legacyMediaHelp);
    const token = await this.run<string>("open_media_source", { path, expected }, operation,
      update && (p => update({ ...p, connect: true })), token => token);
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
