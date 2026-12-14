import {useEffect, useRef, useState} from "react";
import type {TransferProgress, ReportTransfer} from "../transfer-progress";
import {formatSize} from "../archive";

// Keep ownership until cleanup finishes. A late cancellation cannot turn a
// successful native publication into a misleading cancellation notice.
export function useTransfer() {
  const live = useRef<{controller: AbortController; final: boolean} | null>(null);
  const [status, setStatus] = useState<TransferProgress | null>(null);
  function clear() {
    const previous = live.current;
    live.current = null;
    if (!previous?.final) previous?.controller.abort();
    setStatus(null);
  }
  useEffect(() => () => {
    const previous = live.current;
    live.current = null;
    if (!previous?.final) previous?.controller.abort();
  }, []);
  function start(stage: string) {
    const run = {controller:new AbortController(),final:false};
    live.current = run;
    const report: ReportTransfer = update => {
      if (live.current !== run || run.controller.signal.aborted) return;
      run.final = !!update.final;
      setStatus(update);
    };
    report({stage});
    return {signal:run.controller.signal,report,finish:()=>{
      if (live.current === run) { live.current = null; setStatus(null); }
    }};
  }
  function cancel() {
    const run = live.current;
    if (!run || run.final) return;
    run.controller.abort();
    setStatus({stage:"Canceling and cleaning up…",final:true});
  }
  return {start,clear,status,cancel};
}

export function TransferStatus({status, action, cancel}: {
  status: TransferProgress; action: "backup" | "restore" | "reading"; cancel: () => void;
}) {
  const {stage,done,total,bytes,space,final} = status;
  const percent = total && done !== undefined ? Math.min(100, Math.floor(100*done/total)) : undefined;
  return <section className="soc-transfer" aria-label={stage}>
    <div className="soc-transfer-info">
      <div className="soc-transfer-line">
        <strong role="status">{stage}</strong>
        <span>{bytes !== undefined && formatSize(bytes)}{bytes !== undefined && percent !== undefined && " · "}
          {percent !== undefined && percent + "%"}</span>
      </div>
      {!final && <progress aria-label={stage} max={100} value={percent}/>}
      {space && <small>{space}</small>}
    </div>
    {!final && <button type="button" className="soc-vault-action" onClick={cancel}>Cancel {action}</button>}
  </section>;
}
