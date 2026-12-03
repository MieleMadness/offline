import { useId, useState } from "react";
import { fileName, formatNumber } from "../archive";
import { dateLabel, type ImportedArchive } from "../social-model";
import type { TextSearchTarget } from "../text-index";
import { ArchivePhoto, MediaStrip } from "./ArchivePhoto";

export type AiResultTarget = TextSearchTarget | { kind: "photo"; member: string; zipPath: string };

export default function AiResultDetails({ archive, target, sourceZip }: {
  archive: ImportedArchive;
  target: AiResultTarget;
  sourceZip: string | null;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const labels = { post: "View post", message: "View message", data: "View record", photo: "Open photo" };
  return <div className="soc-ai-result-detail">
    <button type="button" className="soc-show-more" aria-expanded={open} aria-controls={id}
      onClick={() => setOpen(value => !value)}>
      {open ? "Close preview" : labels[target.kind]}
    </button>
    <div id={id} hidden={!open}>
      {open && <AiResultContent archive={archive} target={target} sourceZip={sourceZip}/>}
    </div>
  </div>;
}

export function AiResultContent({ archive, target, sourceZip }: {
  archive: ImportedArchive;
  target: AiResultTarget;
  sourceZip: string | null;
}) {
  if (target.kind === "photo") {
    return <ArchivePhoto zipPath={target.zipPath} member={target.member}
      caption={"Archived photo: " + fileName(target.member)} fullSize/>;
  }

  const social = archive.social;
  if (target.kind === "post") {
    const post = social.posts[target.index];
    if (post) return <article className="soc-record">
      <div><strong>{post.author || "Archived post"}</strong><span>{dateLabel(post.timestamp, "full")}</span></div>
      {post.text && <p>{post.text}</p>}
      <MediaStrip zipPath={sourceZip} paths={post.mediaPaths} count={post.mediaCount}/>
      {post.mediaCount > 0 && !post.mediaPaths?.length &&
        <p>{formatNumber(post.mediaCount)} media references</p>}
      <p className="soc-record-source">Source: <bdi>{post.sourcePath}</bdi></p>
    </article>;
  } else if (target.kind === "message") {
    const thread = social.conversations[target.thread];
    const message = thread?.messages[target.index];
    if (thread && message) return <article className="soc-record">
      <div><strong>{message.sender}</strong><span>{dateLabel(message.timestamp, "full")}</span></div>
      <p>Conversation: <bdi>{thread.title}</bdi></p>
      {message.text && <p>{message.text}</p>}
      <MediaStrip zipPath={sourceZip} paths={message.mediaPaths} count={message.attachments} compact/>
      {message.attachments > 0 && !message.mediaPaths?.length &&
        <p>{formatNumber(message.attachments)} attachment references</p>}
    </article>;
  } else {
    const category = social.dataCategories[target.category];
    const record = category?.records[target.index];
    if (category && record) return <article className="soc-record">
      <div><strong>{record.title}</strong><span>{dateLabel(record.timestamp, "full")}</span></div>
      <p>{category.label}</p>
      <p>{record.detail}</p>
      <p className="soc-record-source">Source: <bdi>{record.sourcePath}</bdi></p>
    </article>;
  }

  return <p role="status">This item is no longer available in the current preview.</p>;
}
