import type {ReactNode} from "react";
import {File} from "lucide-react";
import {clockLabel, messageDays, type ChatMessage} from "../social-model";
import {Avatar, timeISOString} from "./Shared";
import {MediaStrip} from "./ArchivePhoto";

export default function MessageDays({messages,sourceZip,action}: {
  messages: ChatMessage[];
  sourceZip: string | null;
  action?: (message: ChatMessage) => ReactNode;
}) {
  const groups = messageDays(messages);
  return <>
    {groups.map((group) => <div key={group.key}>
      <div className="soc-chat-date"><span>{group.label}</span></div>
      {group.messages.map((message) => <article className="soc-message" key={message.id}>
        <Avatar name={message.sender}/>
        <div className="soc-message-main">
          <div className="soc-message-label"><strong>{message.sender}</strong>
            <time dateTime={timeISOString(message.timestamp)}>{clockLabel(message.timestamp)}</time></div>
          <div className="soc-message-bubble">
            {message.text && <p>{message.text}</p>}
            {message.mediaPaths?.length ? <MediaStrip sourceToken={sourceZip} paths={message.mediaPaths}
              count={message.attachments} compact/> : null}
            {message.attachments > 0 && !message.mediaPaths?.length && <span className="soc-attachment">
              <File size={14} aria-hidden="true"/>
              {message.attachments} attachment{message.attachments === 1 ? "" : "s"} referenced</span>}
          </div>
          {action?.(message)}
        </div>
      </article>)}
    </div>)}
  </>;
}
