import {describe, expect, it} from "vitest";
import {WorkspaceOperations} from "./workspace-operations";

describe("workspace operation lifetime", () => {
  it("permits one active lease and invalidates it when finished", () => {
    const workspace = new WorkspaceOperations(), operation = workspace.begin()!;
    operation.check(); expect(workspace.begin()).toBeNull();
    expect(workspace.finish(operation)).toBe(true); expect(workspace.busy).toBe(false);
    expect(() => operation.check()).toThrow("no longer active");
  });
  it("lock aborts synchronously and late completion cannot finish a new operation", () => {
    const workspace = new WorkspaceOperations(), old = workspace.begin()!;
    let cancelled = false; old.signal.addEventListener("abort", () => { cancelled = true; });
    workspace.cancel(); expect(cancelled).toBe(true);
    const next = workspace.begin()!;
    expect(() => old.check()).toThrow(); expect(workspace.finish(old)).toBe(false);
    next.check(); expect(workspace.busy).toBe(true);
  });
  it("unmount refuses new work and effect replay never revives an old lease", () => {
    const workspace = new WorkspaceOperations(), old = workspace.begin()!;
    workspace.dispose(); expect(workspace.begin()).toBeNull();
    workspace.activate(); const next = workspace.begin()!;
    expect(old.signal.aborted).toBe(true); expect(() => old.check()).toThrow();
    next.check(); expect(next.signal.aborted).toBe(false);
  });
  it("family workspaces have independent cancellation and completion", () => {
    const familyA = new WorkspaceOperations(), familyB = new WorkspaceOperations();
    const a = familyA.begin()!, b = familyB.begin()!;
    familyA.dispose(); expect(a.signal.aborted).toBe(true); b.check();
    expect(familyA.finish(b)).toBe(false); expect(familyB.finish(b)).toBe(true);
  });
});
