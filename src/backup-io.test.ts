import {beforeEach, describe, expect, it, vi} from "vitest";
import {invoke} from "@tauri-apps/api/core";
import {readBackupFile, saveBackupFile, withBackupReader} from "./backup-io";

vi.mock("@tauri-apps/api/core", () => ({invoke: vi.fn()}));
const bridge = vi.mocked(invoke);
const path = "fictional.offlinevault";
const token = "fictional-transfer";
beforeEach(() => { bridge.mockReset(); });

describe("bounded native backup transfers", () => {
  it("preserves Unicode across chunk boundaries with exact byte offsets", async () => {
    const content = "a".repeat(Math.floor(2 * 1024 * 1024 / 3) - 1) + "🌲" + "b".repeat(2000000);
    const size = new TextEncoder().encode(content).length;
    const received: string[] = [];
    let position = 0;
    bridge.mockImplementation(async (command, args) => {
      if (command === "start_backup_transfer") {
        expect(args).toEqual({path, size});
        return [token, size];
      }
      if (command === "transfer_backup_chunk") {
        const {offset, chunk} = args as {offset: number; chunk: string};
        expect(offset).toBe(position);
        const bytes = new TextEncoder().encode(chunk);
        expect(bytes.length).toBeLessThanOrEqual(2 * 1024 * 1024);
        received.push(new TextDecoder().decode(bytes));
        position += bytes.length;
        return [position, ""];
      }
      expect(args).toEqual({token, commit: true});
    });
    await saveBackupFile(path, content);
    expect(received.length).toBeGreaterThan(1);
    expect(received.join("")).toBe(content);
    expect(position).toBe(size);
  });

  it("discards pending data when locking after a chunk", async () => {
    const controller = new AbortController();
    bridge.mockResolvedValueOnce([token, 4]).mockImplementationOnce(async () => {
      controller.abort();
      return [4, ""];
    }).mockResolvedValueOnce(undefined);
    await expect(saveBackupFile(path, "test", controller.signal)).rejects.toMatchObject({name: "AbortError"});
    expect(bridge).toHaveBeenLastCalledWith("end_backup_transfer", {token, commit: false});
  });

  it("accepts the enlarged stream boundary and closes oversized transfers before reading",async()=>{
    const limit=528*1024*1024;
    for(const size of [limit,limit+1]){
      bridge.mockResolvedValueOnce([token,size,true]).mockResolvedValueOnce(undefined);
      const open=withBackupReader(path,async reader=>reader.size);
      if(size===limit) await expect(open).resolves.toBe(size);
      else await expect(open).rejects.toThrow("incomplete");
      expect(bridge).toHaveBeenLastCalledWith("end_backup_transfer",{token,commit:false});
    }
  });

  it("refuses truncated reads and allows retry", async () => {
    bridge.mockResolvedValueOnce([token, 5]).mockResolvedValueOnce([5, "lost"]).mockResolvedValueOnce(undefined);
    await expect(readBackupFile(path)).rejects.toThrow("incomplete");
    expect(bridge).toHaveBeenLastCalledWith("end_backup_transfer", {token, commit: false});
    bridge.mockResolvedValueOnce([token, 5]).mockResolvedValueOnce([1, "a"])
      .mockResolvedValueOnce([5, "🌲"]).mockResolvedValueOnce(undefined);
    expect(await readBackupFile(path)).toBe("a🌲");
  });
});
