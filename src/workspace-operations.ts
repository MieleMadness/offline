export interface WorkspaceOperation {
  readonly signal: AbortSignal;
  check(): void;
}

/** One mounted workspace owns each lease. Cancelling invalidates every late result. */
export class WorkspaceOperations {
  private mounted = true;
  private current?: {operation: WorkspaceOperation; controller: AbortController};

  get busy() { return this.current !== undefined; }
  activate() { this.mounted = true; }
  begin(): WorkspaceOperation | null {
    if (!this.mounted || this.current) return null;
    const controller = new AbortController();
    const operation: WorkspaceOperation = {
      signal: controller.signal,
      check: () => {
        controller.signal.throwIfAborted();
        if (!this.mounted || this.current?.operation !== operation) {
          throw new DOMException("This workspace operation is no longer active.", "AbortError");
        }
      },
    };
    this.current = {operation, controller};
    return operation;
  }
  finish(operation: WorkspaceOperation): boolean {
    if (this.current?.operation !== operation) return false;
    this.current = undefined;
    return true;
  }
  cancel() {
    const previous = this.current;
    this.current = undefined;
    previous?.controller.abort();
  }
  dispose() { this.mounted = false; this.cancel(); }
}
