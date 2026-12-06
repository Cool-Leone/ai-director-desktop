import { useEffect, useRef, useState } from "react";
import type { LearningReferenceVideo, LearningVideoShot } from "./LearningVideoEditor";
import { learningClipThumbnail } from "./learningClipThumbnails";
import { learningFrameTolerance, learningVideoDurationTimecode, learningVideoTimecode } from "./learningVideoTimecode";

export function LearningVideoTimeline({ video, ranges, time, busy, onSeek, onClearSegments, onMergePrevious, onSplit }: {
  video: LearningReferenceVideo; ranges: LearningVideoShot[]; time: number; busy: boolean; onSeek: (time: number) => void; onClearSegments: () => void; onMergePrevious: () => void; onSplit: () => void;
}) {
  const track = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [images, setImages] = useState<Record<number, string>>({});
  const duration = video.duration ?? 0;
  const canClearSegments = Number.isFinite(duration) && duration > 0 && (video.draftShots !== undefined || video.clips !== undefined)
    && !(ranges.length === 1 && ranges[0].start === 0 && ranges[0].end === duration);
  const frameRate = video.frameRate && Number.isFinite(video.frameRate) && video.frameRate > 0 ? video.frameRate : 24;
  const timeLabel = (seconds: number) => learningVideoTimecode(seconds, frameRate);
  const lastFrame = Math.max(0, Math.ceil(duration * frameRate - 1e-6) - 1);
  const position = useRef(time); position.current = time;
  const seek = (target: number) => { position.current = target; onSeek(target); };
  const stepFrame = (direction: -1 | 1) => {
    if (duration <= 0) return;
    const frame = position.current * frameRate;
    // Media currentTime values can be rounded to microseconds by the player.
    const frameTolerance = frameRate * learningFrameTolerance;
    const next = direction === 1 ? Math.floor(frame + frameTolerance) + 1 : Math.ceil(frame - frameTolerance) - 1;
    seek(Math.max(0, Math.min(lastFrame, next)) / frameRate);
  };
  const latestStep = useRef(stepFrame); latestStep.current = stepFrame;
  useEffect(() => {
    const editor = track.current?.closest(".learning-video-editor");
    const handleKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !["ArrowLeft", "ArrowRight"].includes(event.key)) return;
      const target = event.target;
      if (!(target instanceof HTMLElement) || !editor?.contains(target) || target.isContentEditable || target.closest("input, textarea, select, [role='textbox'], [role='dialog']")) return;
      event.preventDefault(); event.stopPropagation();
      latestStep.current(event.key === "ArrowLeft" ? -1 : 1);
    };
    window.addEventListener("keydown", handleKey, true);
    return () => window.removeEventListener("keydown", handleKey, true);
  }, []);
  const count = width > 0 && duration > 0 ? Math.min(24, Math.max(1, Math.ceil(width / 90))) : 0;
  useEffect(() => {
    if (!track.current) return;
    const observer = new ResizeObserver(entries => setWidth(entries[0].contentRect.width));
    observer.observe(track.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    let disposed = false;
    setImages({});
    for (let index = 0; index < count; index++) {
      void learningClipThumbnail(video.path, duration * (index + 0.5) / count).then(url => {
        if (!disposed) setImages(current => ({ ...current, [index]: url }));
      }).catch(() => undefined);
    }
    return () => { disposed = true; };
  }, [video.path, duration, count]);
  const percent = (value: number) => `${Math.max(0, Math.min(100, value / duration * 100))}%`;
  const selected = ranges.findIndex(range => time >= range.start && (time < range.end || time === duration && range.end === duration));
  const canMergePrevious = selected > 0 && ranges[selected - 1].end === ranges[selected].start;
  const canSplit = ranges.some(range => time > range.start + 0.001 && time < range.end - 0.001);
  const boundaries = [...new Set(ranges.flatMap(range => [range.start, range.end]))].filter(value => value > 0 && value < duration).sort((a, b) => a - b);
  const gaps: {start: number; end: number}[] = [];
  if (video.draftShots !== undefined || video.clips !== undefined) {
    let end = 0;
    for (const range of [...ranges].sort((a, b) => a.start - b.start)) {
      if (range.start > end) gaps.push({ start: end, end: range.start });
      end = Math.max(end, range.end);
    }
    if (end < duration) gaps.push({ start: end, end: duration });
  }
  const seekPointer = (clientX: number) => {
    const bounds = track.current?.getBoundingClientRect();
    if (bounds && bounds.width && duration > 0) seek(Math.max(0, Math.min(duration, (clientX - bounds.left) / bounds.width * duration)));
  };
  return <section className="learning-video-timeline" aria-label="整视频分镜时间条">
    <header><strong title={video.name}>{video.name}</strong><div className="learning-timeline-controls"><div className="learning-timeline-edit-controls" role="group" aria-label="分镜编辑">
      <button type="button" aria-label={selected >= 0 ? `合并镜头${selected + 1}与上一镜` : "与上一镜合并"} title="将当前分镜与上一镜合并" disabled={busy || !canMergePrevious} onClick={onMergePrevious}>合并</button>
      <button type="button" aria-label="在当前时间补切" title="在当前播放位置添加切点" disabled={busy || !canSplit} onClick={onSplit}>补切</button>
    </div><div className="learning-timeline-frame-controls" role="group" aria-label="逐帧定位">
      <button type="button" aria-label="上一帧" title="上一帧（←）" aria-keyshortcuts="ArrowLeft" disabled={duration <= 0 || time <= 0} onClick={() => stepFrame(-1)}><span aria-hidden="true">‹</span> 上一帧</button>
      <button type="button" aria-label="下一帧" title="下一帧（→）" aria-keyshortcuts="ArrowRight" disabled={duration <= 0 || time >= lastFrame / frameRate - 1e-6} onClick={() => stepFrame(1)}>下一帧 <span aria-hidden="true">›</span></button>
    </div></div><span className="learning-timeline-status"><button type="button" disabled={busy || !canClearSegments} title="清除所有切点，恢复为覆盖整个视频的一段" onClick={onClearSegments}>清除分段</button><span>{timeLabel(time)} / {timeLabel(duration)}</span></span></header>
    <div className="learning-timeline-ruler" aria-hidden="true">{Array.from({ length: 5 }, (_, index) => <span key={index}>{timeLabel(duration * index / 4)}</span>)}</div>
    <div ref={track} className="learning-timeline-track" role="slider" tabIndex={duration > 0 ? 0 : -1} aria-label="整视频播放位置" aria-disabled={duration <= 0}
      aria-valuemin={0} aria-valuemax={duration} aria-valuenow={Math.max(0, Math.min(duration, time))} aria-valuetext={timeLabel(time)}
      onPointerDown={event => { if (event.button !== 0) return; event.currentTarget.focus(); event.currentTarget.setPointerCapture(event.pointerId); seekPointer(event.clientX); }}
      onPointerMove={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) seekPointer(event.clientX); }}
      onPointerUp={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); }}
      onKeyDown={event => {
        const target = event.key === "Home" ? 0 : event.key === "End" ? duration : undefined;
        if (target !== undefined && duration > 0) { event.preventDefault(); seek(target); }
      }}>
      <div className="learning-timeline-filmstrip" aria-hidden="true">{Array.from({ length: count }, (_, index) => <div key={index}>{images[index] && <img src={images[index]} alt="" draggable={false} />}</div>)}</div>
      {duration > 0 && <>
        {gaps.map(gap => <div key={gap.start} className="learning-timeline-gap" style={{ left: percent(gap.start), width: percent(gap.end - gap.start) }} title={`未保留片段 · ${timeLabel(gap.start)}–${timeLabel(gap.end)}`} />)}
        {ranges.map((range, index) => <div key={`${range.start}:${range.end}`} className={`learning-timeline-segment${selected === index ? " selected" : ""}`} data-shot-number={index + 1}
          style={{ left: percent(range.start), width: percent(range.end - range.start) }} title={`镜头 ${String(index + 1).padStart(2, "0")} · ${timeLabel(range.start)}–${timeLabel(range.end)} · ${learningVideoDurationTimecode(range.start, range.end, frameRate)}`}>
          {(range.end - range.start) / duration * width >= 32 && <span>{String(index + 1).padStart(2, "0")}</span>}
        </div>)}
        {boundaries.map(value => <div key={value} className="learning-timeline-cut" data-time={value} style={{ left: percent(value) }} aria-hidden="true" />)}
        <div className="learning-timeline-playhead" style={{ left: percent(time) }} aria-hidden="true" />
      </>}
    </div>
  </section>;
}
