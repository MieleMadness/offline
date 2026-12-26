import { describe, expect, it } from "vitest";
import { createNativeHistoryReader, type HistorySourceInvoke, type NativeHistoryRequest } from "./history-source";

const request: NativeHistoryRequest = {path: "C:/fictional.zip", owner: "fictional-owner",
  epoch: "12345678-1234-4234-8234-123456789abc", expected: "a".repeat(64), cursor: null};
function mock(hook?: HistorySourceInvoke) {
  const calls: {command: string; args: Record<string, unknown>}[] = [];
  const token = crypto.randomUUID();
  const call: HistorySourceInvoke = async (command, args) => {
    calls.push({command, args: structuredClone(args)});
    if (hook) return hook(command, args);
    if (command === "reserve_history_source") return token;
    if (command === "read_history_source") return {nextCursor: "more"};
    return null;
  };
  return {calls, call, token};
}
describe("native history source transport", () => {
  it("uses a connected ZIP only during verification and never passes its token to page reads", async () => {
    const {call, calls} = mock();
    const reader = createNativeHistoryReader(new AbortController().signal, call, "fictional-media");
    await expect(reader(request)).rejects.toThrow(/one history source/);
    expect(calls).toHaveLength(0);
    await reader({...request, path:""});
    await reader.close!();
    expect(calls[1]!.args).toMatchObject({mediaToken:"fictional-media",path:"",expected:request.expected});
    expect(calls.filter(c => "mediaToken" in c.args).map(c=>c.command)).toEqual(["open_history_source"]);
    expect(calls.at(-1)!.command).toBe("cancel_history_source");
  });
  it("verifies once and reuses the token for later windows", async () => {
    const {call, calls, token} = mock();
    const reader = createNativeHistoryReader(new AbortController().signal, call);
    await reader(request); await reader({...request, cursor: "next-window"});
    expect(calls.map(item => item.command)).toEqual(["reserve_history_source", "open_history_source", "read_history_source", "read_history_source"]);
    expect(calls[2]!.args.token).toBe(token); expect(calls[3]!.args.cursor).toBe("next-window");
    expect(calls[2]!.args).not.toHaveProperty("path");
    await reader.close!(); expect(calls.at(-1)!.command).toBe("cancel_history_source");
  });

  it("releases EOF and can reopen for a retry before the coordinator commits", async () => {
    const token = crypto.randomUUID();
    const {call, calls} = mock(async command => command === "reserve_history_source" ? token : command === "read_history_source" ? {nextCursor: null} : null);
    const reader = createNativeHistoryReader(new AbortController().signal, call);
    await reader(request); await reader(request); await reader.close!();
    expect(calls.filter(item => item.command === "open_history_source")).toHaveLength(2);
    expect(calls.filter(item => item.command === "cancel_history_source")).toHaveLength(2);
  });

  it("releases a reservation that arrives after cancellation without opening a file", async () => {
    const token = crypto.randomUUID();
    let finish!: (value: unknown) => void;
    const {call, calls} = mock(async command => command === "reserve_history_source" ? new Promise(resolve => { finish = resolve; }) : null);
    const controller = new AbortController(), reader = createNativeHistoryReader(controller.signal, call);
    const pending = reader(request); controller.abort(); finish(token);
    await expect(pending).rejects.toMatchObject({name: "AbortError"}); await reader.close!();
    expect(calls.some(item => item.command === "open_history_source")).toBe(false);
    expect(calls.filter(item => item.command === "cancel_history_source")).toHaveLength(1);
  });

  it("sends cancellation while verification is pending and never requests a batch", async () => {
    const token = crypto.randomUUID(); let finish!: (value: unknown) => void, started!: () => void;
    const opened = new Promise<void>(resolve => { started = resolve; });
    const {call, calls} = mock(async command => {
      if (command === "reserve_history_source") return token;
      if (command === "open_history_source") { started(); return new Promise(resolve => { finish = resolve; }); }
      return null;
    });
    const controller = new AbortController(), reader = createNativeHistoryReader(controller.signal, call);
    const pending = reader(request); await opened; controller.abort(); await reader.close!();
    expect(calls.at(-1)!.command).toBe("cancel_history_source"); finish(null);
    await expect(pending).rejects.toMatchObject({name: "AbortError"});
    expect(calls.some(item => item.command === "read_history_source")).toBe(false);
  });

  it("does not return a late batch after cancellation", async () => {
    const token = crypto.randomUUID(); let finish!: (value: unknown) => void, started!: () => void;
    const reading = new Promise<void>(resolve => { started = resolve; });
    const {call} = mock(async command => {
      if (command === "reserve_history_source") return token;
      if (command === "read_history_source") { started(); return new Promise(resolve => { finish = resolve; }); }
      return null;
    });
    const controller = new AbortController(), reader = createNativeHistoryReader(controller.signal, call);
    const pending = reader(request); await reading; controller.abort(); await reader.close!(); finish({nextCursor: null});
    await expect(pending).rejects.toMatchObject({name: "AbortError"});
  });

  it("rejects owner, generation, source and path retargeting", async () => {
    const {call, calls} = mock(); const reader = createNativeHistoryReader(new AbortController().signal, call);
    await reader(request);
    for (const changed of [{owner: "other"}, {epoch: crypto.randomUUID()}, {expected: "b".repeat(64)}, {path: "C:/different.zip"}]) {
      await expect(reader({...request, ...changed})).rejects.toThrow("new source reader");
    }
    expect(calls.filter(item => item.command === "read_history_source")).toHaveLength(1); await reader.close!();
  });

  it("rejects overlapping requests and releases after an open error", async () => {
    const token = crypto.randomUUID(); let fail!: (value: unknown) => void, started!: () => void;
    const opened = new Promise<void>(resolve => { started = resolve; });
    const {call, calls} = mock(async command => {
      if (command === "reserve_history_source") return token;
      if (command === "open_history_source") { started(); return new Promise((_resolve, reject) => { fail = reject; }); }
      return null;
    });
    const reader = createNativeHistoryReader(new AbortController().signal, call);
    const pending = reader(request); await opened;
    await expect(reader(request)).rejects.toThrow("already has a request"); fail(new Error("Fictional fingerprint mismatch"));
    await expect(pending).rejects.toThrow("fingerprint mismatch"); expect(calls.at(-1)!.command).toBe("cancel_history_source"); await reader.close!();
  });

  it("does not invoke native work after explicit close or an already aborted signal", async () => {
    const {call, calls} = mock(); const reader = createNativeHistoryReader(new AbortController().signal, call);
    await reader.close!(); await expect(reader(request)).rejects.toThrow("closed");
    const cancelled = createNativeHistoryReader(AbortSignal.abort(), call);
    await expect(cancelled(request)).rejects.toMatchObject({name: "AbortError"}); await cancelled.close!(); expect(calls).toEqual([]);
  });
});
