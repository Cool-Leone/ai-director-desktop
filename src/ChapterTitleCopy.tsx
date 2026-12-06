import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import "./chapterTitleCopy.css";

export function ChapterTitleCopy({ title }: { title: string }) {
  const match = title.match(/^(\s*第\s*[0-9０-９零〇一二三四五六七八九十百千万两]+\s*章\s*(?:[-—–:：·、.]\s*)?)([\s\S]*)$/);
  const prefix = match?.[1] ?? "";
  const name = (match?.[2] ?? title).trim();
  const [notice, setNotice] = useState<{ message: string; left: number; top: number } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const attempt = useRef(0);

  useEffect(() => () => {
    clearTimeout(timer.current);
    attempt.current++;
  }, []);

  async function copy(button: HTMLButtonElement) {
    const currentAttempt = ++attempt.current;
    clearTimeout(timer.current);
    setNotice(null);
    const rect = button.getBoundingClientRect();
    let message = "已复制章节名称";
    try {
      await navigator.clipboard.writeText(name);
    } catch {
      message = "复制失败，请重试";
    }
    if (attempt.current !== currentAttempt) return;
    setNotice({ message, left: rect.left, top: rect.top - 8 });
    timer.current = setTimeout(() => setNotice(null), 1500);
  }

  return <h3 className="chapter-copy-heading">
    {prefix && <span className="chapter-title-prefix">{prefix}</span>}
    {name && <button type="button" className="chapter-title-copy" title="点击复制章节名称" aria-label={`复制章节名称：${name}`} onClick={event => void copy(event.currentTarget)}>{name}</button>}
    {notice && createPortal(<span className="chapter-title-copy-notice" role="status" style={{ left: notice.left, top: notice.top }}>{notice.message}</span>, document.body)}
  </h3>;
}
