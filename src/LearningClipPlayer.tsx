import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { convertFileSrc } from "@tauri-apps/api/core";
import { learningClipThumbnail } from "./learningClipThumbnails";
import { learningVideoDurationTimecode, learningVideoSeekTime } from "./learningVideoTimecode";

type Props = {
  path: string; start: number; end: number; sourceOffset: number; number: number;
  active: boolean; loop?: boolean; onActivate: () => void; onTime: (sourceTime: number) => void;
  onPrevious?: () => void; onNext?: () => void; hasPrevious?: boolean; hasNext?: boolean; onLoop?: () => void;
  compact?: boolean; controlsTarget?: HTMLElement | null;
  autoPlay?: boolean; seekTime?: number; seekVersion?: number; onStart?: () => void; frameRate?: number;
  holdFrame?: boolean;
};

/** The bounds use source timestamps for drafts and local timestamps for rendered clips. */
export function LearningClipPlayer(props: Props) {
  const { start, end, active, number, loop = false } = props;
  const player = useRef<HTMLVideoElement>(null);
  const screen = useRef<HTMLDivElement>(null);
  const [thumbnail, setThumbnail] = useState<string>();
  const latest = useRef(props); latest.current = props;
  const request = useRef(0);
  const shouldPlay = useRef(false);
  const finished = useRef(false);
  const [playing, setPlaying] = useState(false);
  const [position, setPosition] = useState(0);
  const [muted, setMuted] = useState(false);
  const [error, setError] = useState("");
  const [frameReady, setFrameReady] = useState(true);
  const showDecodedFrame = () => {
    const video = player.current;
    if (!video || video.seeking || video.readyState < 2) return;
    // seeked + HAVE_CURRENT_DATA confirms that the target frame is decoded.
    setFrameReady(true);
  };
  const pausedSeekTime = () => Math.max(start, Math.min(end - 0.001, learningVideoSeekTime(latest.current.seekTime ?? start, latest.current.frameRate)));
  const length = end - start;
  useEffect(() => {
    setThumbnail(undefined);
    if (!props.compact || !screen.current) return;
    let disposed = false;
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      // A frame inside the shot avoids showing a transition from its boundary.
      void learningClipThumbnail(props.path, start + (end - start) / 2).then(url => {
        if (!disposed) setThumbnail(url);
      }).catch(() => undefined);
    }, { rootMargin: "120px" });
    observer.observe(screen.current);
    return () => { disposed = true; observer.disconnect(); };
  }, [props.path, start, end, props.compact]);
  const updatePosition = (time: number) => {
    setPosition(Math.max(0, Math.min(length, time - start)));
    latest.current.onTime(time + latest.current.sourceOffset);
  };
  const play = () => {
    const video = player.current;
    if (!video || !latest.current.active) return;
    setError("");
    if (video.error) video.load();
    if (finished.current || video.currentTime < start || video.currentTime >= end - 0.001) {
      video.currentTime = start;
      updatePosition(start);
    }
    finished.current = false;
    shouldPlay.current = true;
    latest.current.onStart?.();
    const pending = ++request.current;
    void video.play().catch((error: DOMException) => {
      if (pending !== request.current || !latest.current.active || error.name === "AbortError") return;
      setPlaying(false);
      setError("暂时无法播放，请点击重试或检查视频文件。");
    });
  };
  const finish = () => {
    const video = player.current;
    if (!video || !active || finished.current) return;
    if (loop) {
      video.currentTime = start;
      updatePosition(start);
      if (video.paused) play();
    } else {
      finished.current = true;
      shouldPlay.current = false;
      video.pause();
      // Keep the last frame of this shot visible instead of the next shot's first frame.
      video.currentTime = Math.max(start, Math.min(end, video.duration || end) - 0.001);
      updatePosition(end);
    }
  };
  const track = () => {
    const video = player.current;
    if (!video || !active || video.seeking || finished.current) return;
    if (video.currentTime >= end) finish();
    else if (video.currentTime < start) video.currentTime = start;
    else updatePosition(video.currentTime);
  };
  useEffect(() => {
    const video = player.current;
    if (!active) { shouldPlay.current = false; video?.pause(); if (video?.currentSrc) video.load(); setPlaying(false); return; }
    if (props.autoPlay !== false) play();
    const scroll = requestAnimationFrame(() => video?.closest("article")?.scrollIntoView({ block: "nearest" }));
    return () => { request.current++; video?.pause(); cancelAnimationFrame(scroll); };
  }, [active]);
  useEffect(() => {
    if (props.autoPlay !== false) return;
    shouldPlay.current = false;
    request.current++;
    player.current?.pause();
    finished.current = false;
  }, [props.seekVersion]);
  useEffect(() => {
    if (props.autoPlay !== false || !props.holdFrame) return;
    shouldPlay.current = false;
    request.current++;
    player.current?.pause();
    setPlaying(false);
  }, [props.autoPlay, props.holdFrame]);
  useEffect(() => {
    const video = player.current;
    if (props.autoPlay !== false || props.holdFrame || !video || video.readyState < 1 || !video.paused) return;
    const time = pausedSeekTime();
    if (Math.abs(video.currentTime - time) > 0.000001) { setFrameReady(false); video.currentTime = time; }
  }, [props.seekTime, props.seekVersion, props.frameRate, props.holdFrame, start, end]);
  useEffect(() => {
    if (!active || !playing) return;
    let frame: number;
    const tick = () => { track(); frame = requestAnimationFrame(tick); };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [active, playing, loop, start, end]);
  const playbackButton = <button type="button" className="learning-clip-play" aria-label={`${playing ? "暂停" : "播放"}镜头${number}片段`} onClick={() => {
    if (!active) props.onActivate();
    else if (playing) { shouldPlay.current = false; request.current++; player.current?.pause(); }
    else play();
  }}><span aria-hidden="true">{playing ? "Ⅱ" : "▶"}</span></button>;
  return <div className="learning-clip-media">
    <div ref={screen} aria-busy={!frameReady} className={`learning-clip-screen${playing ? " is-playing" : ""}${!frameReady && props.autoPlay === false ? " is-seeking" : ""}`}>
      <video ref={player} playsInline muted={muted} preload={props.autoPlay === false ? "auto" : "none"} poster={thumbnail} src={active ? convertFileSrc(props.path) : undefined}
        aria-label={`镜头${number}片段播放器`} onLoadedMetadata={event => {
          if (latest.current.active) {
            const time = props.autoPlay === false ? pausedSeekTime() : start;
            event.currentTarget.currentTime = time; finished.current = false;
            if (props.autoPlay !== false) updatePosition(start);
          }
        }} onSeeking={() => setFrameReady(false)} onSeeked={showDecodedFrame} onLoadedData={showDecodedFrame} onTimeUpdate={track} onPlay={event => {
          if (!latest.current.active || !shouldPlay.current) event.currentTarget.pause();
          else setPlaying(true);
        }} onPause={() => setPlaying(false)} onEnded={finish} onError={() => {
          if (latest.current.active) { setPlaying(false); setError("片段无法播放，请检查视频文件。"); }
        }} />
      {props.controlsTarget === undefined && playbackButton}
      {active && props.compact && error && <p className="learning-clip-preview-error" role="alert">{error}</p>}
    </div>
    {props.controlsTarget && createPortal(playbackButton, props.controlsTarget)}
    {active && !props.compact && <div className="learning-clip-playback">
      <label className="learning-clip-progress"><input type="range" aria-label={`镜头${number}播放进度`} min="0" max={length} step="0.001" value={position} onChange={event => {
        const video = player.current; if (!video || video.readyState < 1) return;
        const time = start + Number(event.target.value);
        finished.current = false;
        video.currentTime = Math.min(time, end - 0.001);
        updatePosition(time);
        if (time >= end) finish();
      }} /><span>{learningVideoDurationTimecode(start + (props.sourceOffset ?? 0), start + (props.sourceOffset ?? 0) + position, props.frameRate)} / {learningVideoDurationTimecode(start + (props.sourceOffset ?? 0), end + (props.sourceOffset ?? 0), props.frameRate)}</span></label>
      <div className="learning-clip-playback-actions">
        <button type="button" disabled={!props.hasPrevious} onClick={props.onPrevious}>上一镜</button>
        <button type="button" onClick={() => { finished.current = true; play(); }}>重播</button>
        <button type="button" aria-pressed={loop} onClick={props.onLoop}>循环播放</button>
        <button type="button" aria-label={`${muted ? "开启" : "静音"}镜头${number}声音`} aria-pressed={muted} onClick={() => setMuted(!muted)}>{muted ? "已静音" : "原声"}</button>
        <button type="button" disabled={!props.hasNext} onClick={props.onNext}>下一镜</button>
      </div>
      {error && <p className="form-error" role="alert">{error}</p>}
    </div>}
  </div>;
}
