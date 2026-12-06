import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import "./chapterTitleCopy.css";

export function ChapterWordCountCopy({ text, count }: { text: string; count: number }) {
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
    let message = "已复制正文内容";
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      message = "复制失败，请重试";
    }
    if (attempt.current !== currentAttempt) return;
    setNotice({ message, left: rect.left, top: rect.top - 8 });
    timer.current = setTimeout(() => setNotice(null), 1500);
  }

  return <>
    <button type="button" className="chapter-word-count chapter-word-count-copy" disabled={!text.trim()} title={text.trim() ? "点击复制正文内容" : "暂无正文内容"} aria-label={`复制正文内容，${count.toLocaleString("zh-CN")} 字`} onClick={event => void copy(event.currentTarget)}>{count.toLocaleString("zh-CN")} 字</button>
    {notice && createPortal(<span className="chapter-title-copy-notice" role="status" style={{ left: notice.left, top: notice.top }}>{notice.message}</span>, document.body)}
  </>;
}
