import { useEffect, useRef, useState } from "react";
import type { MusicDraft } from "./MusicGenerator";

export function MusicCreationRecord({ draft, style, song }: { draft?: MusicDraft; style: string; song: boolean }) {
  const [copied, setCopied] = useState("");
  const [error, setError] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async (field: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setError(""); setCopied(field); clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(""), 1400);
    } catch { setError("复制失败，请手动选择文本复制。"); }
  };
  const prompt = draft?.prompt ?? (style.startsWith("AI 生成") ? "" : style);
  return <section className="media-prompt-block music-creation-record" aria-label="音频创作记录">
    <div className="media-prompt-heading"><span>创作记录</span></div>
    <div className="music-record-section"><div className="media-prompt-heading"><strong>{draft?.mode === "audio" ? "音频提示词" : "音乐风格"}</strong>{prompt && <button type="button" aria-label="复制音乐风格" onClick={() => void copy("style", prompt)}>{copied === "style" ? "已复制" : "复制"}</button>}</div><p className={prompt ? undefined : "empty"}>{prompt || "暂无音乐风格记录"}</p></div>
    {(draft ? ["song", "cover"].includes(draft.mode) : song) && <details className="music-record-section music-record-lyrics" open>
      <summary>歌词</summary>
      {draft?.lyrics ? <><div className="music-record-copy"><button type="button" aria-label="复制歌词" onClick={() => void copy("lyrics", draft.lyrics)}>{copied === "lyrics" ? "已复制" : "复制歌词"}</button></div><p>{draft.lyrics}</p></> : <p className="empty">暂无歌词记录</p>}
    </details>}
    {draft?.mode === "cover" && draft.audioPath && <div className="music-record-section"><div className="media-prompt-heading"><strong>原音频</strong></div><p>{draft.audioPath.split(/[\\/]/).pop()}</p></div>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
