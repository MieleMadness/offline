import {afterEach,describe,expect,it,vi} from "vitest";
import {invoke} from "@tauri-apps/api/core";
import {storageAdvice} from "./transfer-progress";

vi.mock("@tauri-apps/api/core",()=>({invoke:vi.fn()}));
afterEach(()=>{ vi.unstubAllGlobals(); vi.clearAllMocks(); });

describe("backup storage guidance",()=>{
  it("uses the selected destination even when the app quota is low",async()=>{
    vi.stubGlobal("navigator",{storage:{estimate:async()=>({quota:1,usage:1})}});
    vi.mocked(invoke).mockResolvedValueOnce(4096);
    const advice=await storageAdvice("fictional.offlinevault",2048);
    expect(invoke).toHaveBeenCalledWith("backup_free_bytes",{path:"fictional.offlinevault"});
    expect(advice).toContain("available on the selected drive");
    expect(advice).not.toContain("low");
  });
  it.each([[0,4096],[8192,0]])("warns on either low disk or exhausted app quota",async(disk,quota)=>{
    vi.stubGlobal("navigator",{storage:{estimate:async()=>({quota,usage:0})}});
    vi.mocked(invoke).mockResolvedValueOnce(disk);
    expect(await storageAdvice(null,2048)).toContain("0 B available for this app. Space may be low");
  });
  it("leaves transfers available if neither estimate can be obtained",async()=>{
    vi.stubGlobal("navigator",{});
    vi.mocked(invoke).mockRejectedValueOnce(Error("unavailable"));
    expect(await storageAdvice(null,3000)).toContain("Free space unknown");
  });
});
