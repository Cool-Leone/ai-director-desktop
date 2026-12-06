import React from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkBreaks from "remark-breaks";
import { ChatMessageCopyButtons } from "./ChatMessageCopyButtons";

export function ChatMessageText({ text, user = false, showCopyActions = true, leadingActions }: { text: string; user?: boolean; showCopyActions?: boolean; leadingActions?: React.ReactNode }) {
  return <div className={`ai-message-content${user ? " user" : ""}`}>
    {user ? <p className="ai-message-text">{text}</p> : <div className="ai-message-markdown">
    <ReactMarkdown
      remarkPlugins={[remarkGfm, remarkBreaks]}
      skipHtml
      components={{
        table: ({ children }) => <div className="ai-message-table-scroll"><table>{children}</table></div>,
        a: ({ children, href, title }) => <a href={href} title={title} target="_blank" rel="noopener noreferrer">{children}</a>,
      }}
    >{text}</ReactMarkdown>
    </div>}
    {showCopyActions && <ChatMessageCopyButtons text={text} user={user} leadingActions={leadingActions} />}
  </div>;
}
