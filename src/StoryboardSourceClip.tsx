import { useEffect, useRef, useState, type ReactNode } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { learningClipThumbnail } from "./learningClipThumbnails";
import { learningVideoDurationTimecode, learningVideoTimecode } from "./learningVideoTimecode";

export function StoryboardSourceClip({ path, start, end, frameRate, number, active, onActivate, useReference, onReferenceChange }: {
  path: string; start: number; end: number; frameRate?: number; number: string; active: boolean; onActivate: () => void;
  useReference?: boolean; onReferenceChange?: (value: boolean) => void;
}) {
  return <StoryboardClipPlayer path={path} start={start} end={end} frameRate={frameRate} label={`分镜 ${number} 原片段`} active={active} onActivate={onActivate}
    details={<span>{learningVideoTimecode(start, frameRate)}–{learningVideoTimecode(end, frameRate)} · {learningVideoDurationTimecode(start, end, frameRate)}</span>}
    actions={onReferenceChange && <button type="button" aria-label={`使用分镜 ${number} 原片段作为视频参考`} title="生成视频时发送此原片段（包含原声）" aria-pressed={Boolean(useReference)} onClick={() => onReferenceChange(!useReference)}>参考</button>} />;
}

export function StoryboardClipPlayer({ path, start = 0, end: clipEnd, frameRate, label, active, onActivate, details, overlay, actions, poster: suppliedPoster, generated = false, muted: controlledMuted, onMutedChange, playbackVersion = 0 }: {
  path: string; start?: number; end?: number; frameRate?: number; label: string; active: boolean; onActivate: () => void;
  details?: ReactNode; overlay?: ReactNode; actions?: ReactNode; poster?: string; generated?: boolean;
  muted?: boolean; onMutedChange?: (muted: boolean) => void; playbackVersion?: number;
}) {
  const screen = useRef<HTMLDivElement>(null);
  const player = useRef<HTMLVideoElement>(null);
  const [poster, setPoster] = useState<string>();
  const [playing, setPlaying] = useState(false);
  const [position, setPosition] = useState(0);
  const [localMuted, setLocalMuted] = useState(false);
  const muted = controlledMuted ?? localMuted;
  const setMuted = (value: boolean) => { setLocalMuted(value); onMutedChange?.(value); };
  const [error, setError] = useState("");
  const [visible, setVisible] = useState(false);
  const [mediaDuration, setMediaDuration] = useState(0);
  const [probedFrameRate, setProbedFrameRate] = useState<number>();
  useEffect(() => {
    if (!generated) return;
    let disposed = false;
    setProbedFrameRate(undefined);
    void invoke<{ frameRate?: number } | null>("read_media_file_metadata", { path }).then(metadata => {
      if (!disposed && metadata?.frameRate && Number.isFinite(metadata.frameRate) && metadata.frameRate > 0) setProbedFrameRate(metadata.frameRate);
    }).catch(() => undefined);
    return () => { disposed = true; };
  }, [generated, path]);
  const displayFrameRate = generated ? probedFrameRate : frameRate;
  const [fullscreen, setFullscreen] = useState(false);
  const finished = useRef(false);
  const end = clipEnd ?? mediaDuration;
  const duration = Math.max(0, end - start);
  const shouldLoad = active || (generated && visible);
  useEffect(() => {
    const syncFullscreenState = () => setFullscreen(document.fullscreenElement === screen.current);
    const exitOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !screen.current || document.fullscreenElement !== screen.current) return;
      event.preventDefault();
      event.stopPropagation();
      void document.exitFullscreen().catch(() => setError("暂时无法退出放大预览，请重试。"));
    };
    document.addEventListener("fullscreenchange", syncFullscreenState);
    document.addEventListener("keydown", exitOnEscape, true);
    return () => {
      document.removeEventListener("fullscreenchange", syncFullscreenState);
      document.removeEventListener("keydown", exitOnEscape, true);
    };
  }, []);
  useEffect(() => {
    let disposed = false;
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      setVisible(true);
      if (suppliedPoster) return;
      void learningClipThumbnail(path, start).then(url => { if (!disposed) setPoster(url); }).catch(() => undefined);
    }, { rootMargin: "120px" });
    if (screen.current) observer.observe(screen.current);
    return () => { disposed = true; observer.disconnect(); };
  }, [path, start, suppliedPoster]);
  const play = () => {
    const video = player.current;
    if (!video || !active) return;
    setError("");
    if (video.error) video.load();
    if (finished.current || video.currentTime < start || video.currentTime >= end - 0.001) {
      video.currentTime = start; setPosition(0);
    }
    finished.current = false;
    void video.play().catch((reason: DOMException) => {
      if (reason.name !== "AbortError") setError("暂时无法播放，请重试或检查视频文件。");
    });
  };
  const track = () => {
    const video = player.current;
    if (!video || !active || video.seeking || finished.current) return;
    if (video.currentTime >= end || video.ended) {
      finished.current = true;
      video.pause();
      video.currentTime = Math.max(start, Math.min(end, video.duration || end) - 0.001);
      setPosition(duration);
    } else if (video.currentTime < start) video.currentTime = start;
    else setPosition(video.currentTime - start);
  };
  useEffect(() => {
    if (!active) { player.current?.pause(); if (player.current && player.current.readyState >= 1) player.current.currentTime = start; setPlaying(false); setPosition(0); }
    else if (player.current && player.current.readyState >= 1) { finished.current = true; play(); }
    const video = player.current;
    return () => { video?.pause(); };
  }, [active, playbackVersion]);
  useEffect(() => {
    if (!active || !playing) return;
    let frame: number;
    const tick = () => { track(); frame = requestAnimationFrame(tick); };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [active, playing, start, end]);
  return <div ref={screen} className={`storyboard-clip-player ${generated ? "storyboard-generated-clip" : "storyboard-source-clip"}`} role="region" aria-label={label}>
    <div className="storyboard-source-screen">
      <video ref={player} src={shouldLoad ? convertFileSrc(path) : undefined} poster={suppliedPoster ?? poster} preload={active ? "auto" : generated && visible ? "metadata" : "none"} muted={muted} playsInline aria-label={`${label}播放器`}
        onLoadedMetadata={event => { const video = event.currentTarget; setMediaDuration(Number.isFinite(video.duration) ? video.duration : 0); video.currentTime = start; finished.current = false; if (active) play(); }}
        onPlay={event => { if (!active) event.currentTarget.pause(); else setPlaying(true); }} onPause={() => setPlaying(false)} onTimeUpdate={track} onEnded={track}
        onError={() => { if (shouldLoad) { setPlaying(false); setError("视频无法播放，请检查视频文件。"); } }} />
      <button type="button" className={`storyboard-source-play${playing ? " is-playing" : ""}`} aria-label={`${playing ? "暂停" : "播放"}${label}`} onClick={() => {
        if (!active) onActivate();
        else if (playing) player.current?.pause();
        else play();
      }}>{playing ? "Ⅱ" : "▶"}</button>
      {overlay}
    </div>
    <div className="storyboard-source-range">{details}{generated && <span className="storyboard-generated-duration">{duration ? learningVideoDurationTimecode(start, end, displayFrameRate) : "时长读取中…"}</span>}</div>
    <label className="storyboard-source-progress"><input type="range" aria-label={`${label}播放进度`} min={0} max={duration || 1} step="0.001" value={position} disabled={!active || !duration} onChange={event => {
      const video = player.current;
      if (!video || video.readyState < 1) return;
      const time = Number(event.target.value);
      finished.current = false;
      video.currentTime = start + Math.min(time, duration - 0.001);
      setPosition(time);
    }} /><span>{learningVideoDurationTimecode(start, start + position, displayFrameRate)} / {duration ? learningVideoDurationTimecode(start, end, displayFrameRate) : "--:--:--"}</span></label>
    <div className="storyboard-source-actions">
      <button type="button" aria-label={`重播${label}`} onClick={() => { finished.current = true; if (!active) onActivate(); else play(); }}>重播</button>
      <button type="button" aria-label={`${muted ? "开启" : "静音"}${label}声音`} aria-pressed={muted} onClick={() => setMuted(!muted)}>{muted ? "已静音" : "原声"}</button>
      <button type="button" aria-label={`${fullscreen ? "退出放大" : "放大"}${label}`} onClick={() => {
        const target = screen.current;
        if (!target) return;
        if (document.fullscreenElement === target) void document.exitFullscreen().catch(() => setError("暂时无法退出放大预览，请重试。"));
        else void target.requestFullscreen().catch(() => setError("暂时无法放大预览，请重试。"));
      }}>{fullscreen ? "退出放大" : "放大"}</button>
      {actions}
    </div>
    {error && <p className="storyboard-source-error" role="alert">{error}</p>}
  </div>;
}
