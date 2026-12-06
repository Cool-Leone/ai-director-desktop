import { useEffect, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";

export function MusicSourceAttachment({ path, ready, disabled, onRemove }: { path: string; ready: boolean; disabled: boolean; onRemove: () => void }) {
  const audio = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState("");
  const name = path.split(/[\\/]/).pop() || path;
  useEffect(() => { const player = audio.current; return () => { player?.pause(); }; }, [ready]);
  const toggle = async () => {
    if (!audio.current) return;
    if (!audio.current.paused) { audio.current.pause(); return; }
    setError("");
    try { await audio.current.play(); } catch (err) {
      // Pausing or replacing the source can interrupt a pending play request.
      if (!(err instanceof DOMException && err.name === "AbortError")) setError("无法试听，请检查音频文件。");
    }
  };
  return <div className="music-source-attachments">
    <div className="music-source-attachment" role="group" aria-label="翻唱原音频" title={path}>
      <span className="music-source-icon" aria-hidden="true">♫</span>
      <div className="music-source-name"><strong>{name}</strong><small>{error || (ready ? "翻唱原音频" : "正在读取…")}</small></div>
      <button type="button" className="music-source-play" aria-label={playing ? "暂停试听翻唱原音频" : "试听翻唱原音频"} disabled={!ready} onClick={() => void toggle()}>{playing ? "Ⅱ" : "▶"}</button>
      <button type="button" className="music-source-remove" aria-label="移除翻唱原音频" disabled={disabled} onClick={onRemove}>×</button>
      {ready && <audio ref={audio} preload="none" src={convertFileSrc(path)} onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)} onError={() => { setPlaying(false); setError("无法试听，请检查音频文件。"); }} />}
    </div>
  </div>;
}
