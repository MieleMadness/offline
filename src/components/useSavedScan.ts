import {useEffect, useMemo, useState} from "react";
import {HistoryStore} from "../history-store";
import type {HistoryWorkspace} from "../history-run";
import type {Progress, SavedReader} from "../saved-pages";
import {formatNumber} from "../archive";

type Scan<T> = {store: HistoryStore; index: T | null};
type Scanner<T> = (store: SavedReader, source: string | undefined, query: string,
  signal: AbortSignal, progress: Progress) => Promise<T | null>;

export function useSavedScan<T>({owner, snapshot, workspaceKey}: HistoryWorkspace,
  sourceSha256: string | undefined, query: string, scan: Scanner<T>) {
  const [retry, setRetry] = useState(0);
  const needle = query.trim().toLocaleLowerCase();
  // Do not render a previous query or owner's results while the next effect starts.
  const task = useMemo(() => ({owner, snapshot, workspaceKey, sourceSha256, needle, retry, scan}),
    [owner, snapshot, workspaceKey, sourceSha256, needle, retry, scan]);
  const [result, setResult] = useState<{task: typeof task; scan?: Scan<T>; error?: boolean; progress?: string}>();
  const active = result?.task === task ? result : undefined;
  const refresh = () => setRetry(value => value + 1);

  useEffect(() => {
    const controller = new AbortController();
    const {signal} = controller;
    const timer = setTimeout(async () => {
      try {
        const store = await HistoryStore.open(task.owner, task.snapshot, task.workspaceKey, signal);
        const index = await scan(store, task.sourceSha256, task.needle, signal, (done, pages) => {
          if (done % 16 === 0 && !signal.aborted) setResult({task, progress: formatNumber(done) + " of " + formatNumber(pages) + " batches"});
        });
        if (!signal.aborted) setResult({task, scan: {store, index}});
      } catch {
        if (!signal.aborted) setResult({task, error:true});
      }
    }, task.needle ? 250 : 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [task, scan]);

  return {active, refresh};
}
