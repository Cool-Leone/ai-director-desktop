import React, { useEffect, useRef, useState } from "react";
import { chatMessageCopyText } from "./chatMessageCopy";

type CopyMode = "text" | "markdown";

export function ChatMessageCopyButtons({ text, user, leadingActions }: { text: string; user: boolean; leadingActions?: React.ReactNode }) {
  const [copied, setCopied] = useState<CopyMode | null>(null);
  const [copying, setCopying] = useState(false);
  const [error, setError] = useState(false);
  const operationRef = useRef(0);
  const pendingRef = useRef(false);

  useEffect(() => {
    operationRef.current += 1;
    pendingRef.current = false;
    setCopied(null);
    setCopying(false);
    setError(false);
    return () => { operationRef.current += 1; };
  }, [text, user]);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(null), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const copy = async (mode: CopyMode) => {
    if (pendingRef.current) return;
    const operation = ++operationRef.current;
    pendingRef.current = true;
    setCopying(true);
    setCopied(null);
    setError(false);
    try {
      await navigator.clipboard.writeText(chatMessageCopyText(text, user, mode === "markdown"));
      if (operation === operationRef.current) setCopied(mode);
    } catch {
      if (operation === operationRef.current) setError(true);
    } finally {
      if (operation === operationRef.current) {
        pendingRef.current = false;
        setCopying(false);
      }
    }
  };

  if (!text.trim() && !leadingActions) return null;
  return <div className="ai-message-copy-actions" role="group" aria-label={leadingActions ? "消息操作" : "复制消息"}>
    {leadingActions}
    {text.trim() && <>
    <button type="button" disabled={copying} onClick={() => void copy("text")} aria-label="复制消息正文" title="复制正文，保留换行与列表">
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" /></svg>
      {copied === "text" ? "已复制" : "复制"}
    </button>
    <button type="button" disabled={copying} onClick={() => void copy("markdown")} aria-label="复制消息 Markdown" title="复制原始 Markdown 文本">{copied === "markdown" ? "Markdown 已复制" : "复制 Markdown"}</button>
    <span className={`ai-message-copy-status${error ? " error" : ""}`} role="status">{error ? "复制失败，请重试或手动选择文字复制。" : copied ? "已复制到剪贴板" : ""}</span>
    </>}
  </div>;
}
