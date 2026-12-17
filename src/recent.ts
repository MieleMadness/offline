import { createContext, useContext, useEffect } from "react";
import type { TimelineBookmark } from "./saved-timeline";
import type { MessageBookmark } from "./saved-conversations";
import type { SearchBookmark } from "./saved-search";
import type { PreviewSearchKind } from "./preview-search";

interface ChatFilters {
  messageSearch: string; year: string; attachmentsOnly: boolean; sender: string;
  fromDate: string; throughDate: string; showExtra: boolean;
}
export type Visit =
  | {view: "feed"; year: string; mediaOnly: boolean; query: string; saved?: TimelineBookmark; previewIndex?: number}
  | {view: "messages"; id: string; title: string; query: string; saved?: MessageBookmark; filters?: ChatFilters}
  | {view: "search"; filter: PreviewSearchKind; year: string; query: string; saved?: SearchBookmark}
  | {view: "photos"; mode?: "albums" | "videos"; albumIndex?: number; folder?: string; page: number; query: string};

export function remember(previous: Visit[], visit: Visit) {
  return [visit, ...previous.filter(item => item.view !== visit.view ||
    (item.view === "messages" && visit.view === "messages" && item.id !== visit.id))].slice(0,3);
}

// One provider per open profile. Only a successfully displayed page records
// a return point. Never store the decrypted results, images or reveal state.
export const RecentContext = createContext<{
  initial?: Visit;
  record?: (visit: Visit) => void;
}>({});

export function useVisit(visit: Visit | undefined) {
  const {record} = useContext(RecentContext);
  useEffect(() => {
    if (visit) record?.(visit);
  }, [visit, record]);
}
