import { useState } from "react";
import { LearningClipPlayer } from "./LearningClipPlayer";
import type { LearningReferenceVideo, LearningVideoShot } from "./LearningVideoEditor";
import { learningVideoDurationTimecode, learningVideoTimecode as timeLabel } from "./learningVideoTimecode";

export function LearningClipPanel({ reference, ranges, time, seekVersion, mainPlaying, onPreviewStart, onPreviewTime }: {
  reference?: LearningReferenceVideo; ranges: LearningVideoShot[]; time: number; seekVersion: number;
  mainPlaying: boolean; onPreviewStart: () => void; onPreviewTime: (time: number) => void;
}) {
  const index = ranges.findIndex(range => time >= range.start && (time < range.end || time === reference?.duration && range.end === time));
  const range = ranges[index];
  const clip = range && reference?.clips?.find(clip => clip.start === range.start && clip.end === range.end);
  const [controlsTarget, setControlsTarget] = useState<HTMLSpanElement | null>(null);
  const hasShots = reference?.draftShots !== undefined || reference?.clips !== undefined;
  const rangeLabel = range ? `${timeLabel(range.start, reference?.frameRate)}–${timeLabel(range.end, reference?.frameRate)} · ${learningVideoDurationTimecode(range.start, range.end, reference?.frameRate)}` : undefined;
  return <section className="learning-current-shot" aria-label="当前分镜预览">
    <header><strong>分镜片段</strong>{rangeLabel && <span className="learning-current-shot-range" title={rangeLabel}>{rangeLabel}</span>}<small>{range ? `镜头 ${String(index + 1).padStart(2, "0")} / ${ranges.length}` : "当前分镜"}</small></header>
    <div className="learning-current-shot-screen">
      {range && reference ? <LearningClipPlayer key={`${reference.path}:${range.start}:${range.end}:${clip?.path ?? "draft"}`}
        path={clip?.path ?? reference.path} start={clip ? 0 : range.start} end={clip ? range.end - range.start : range.end}
        sourceOffset={clip ? range.start : 0} number={index + 1} compact controlsTarget={controlsTarget} active autoPlay={false}
        frameRate={reference.frameRate} holdFrame={mainPlaying} seekTime={clip ? time - range.start : time} seekVersion={seekVersion} onActivate={() => {}} onStart={onPreviewStart}
        onTime={value => onPreviewTime(Math.max(range.start, Math.min(range.end - 0.001, value)))} />
        : <div className="learning-current-shot-empty"><strong>{!reference ? "请选择参考视频" : hasShots ? "该区间未保留分镜" : "提取分镜后在此预览"}</strong><span>{reference ? "在时间轴上选择位置，预览对应分镜。" : "导入视频后，提取并检查分镜片段。"}</span></div>}
    </div>
    <footer>{range ? <>
      <div className="learning-current-shot-actions">
        <span className="learning-current-shot-playback" ref={setControlsTarget} />
      </div></> : <span>通过时间轴定位分镜</span>}</footer>
  </section>;
}
