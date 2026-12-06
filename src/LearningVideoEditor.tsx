import { LearningClipPanel } from "./LearningClipPanel";
import { LearningVideoTimeline } from "./LearningVideoTimeline";
import { runLearningClipJob, type ClipExtraction } from "./learningClipJobs";
import { learningVideoTimecode as timeLabel, learningVideoSeekTime, learningVideoFrameTime } from "./learningVideoTimecode";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import type { LearningDocument } from "./learningDocument";
import type { ShotGrouping } from "./learningShotGrouping";

export type LearningAnalysisMode = "shots" | "video" | "both";
export type LearningVideoShot = { index: number; start: number; end: number; confidence?: number };
export type LearningVideoClip = { shot: number; start: number; end: number; path: string; byteSize: number };
export type LearningVideoFrame = { shot: number; start: number; end: number; time: number; path: string; supplemental: boolean };
export type LearningReferenceVideo = { path: string; originalPath: string; byteSize: number; name: string; duration?: number; frameRate?: number; shots?: LearningVideoShot[]; draftShots?: LearningVideoShot[]; clips?: LearningVideoClip[]; detector?: string; frames?: LearningVideoFrame[]; sceneStarts?: number[]; analysis?: string; mode?: LearningAnalysisMode; document?: LearningDocument; storyboardTable?: string; storyboardTaskResponses?: Record<string, string>; generationGrouping?: ShotGrouping };
const extensions = ["mp4", "mov", "webm", "m4v"];
function VideoThumbnail({ path }: { path: string }) {
  const [thumbnail, setThumbnail] = useState("");
  useEffect(() => {
    let disposed = false;
    void invoke<string>("generate_video_thumbnail", { path }).then(result => { if (!disposed) setThumbnail(convertFileSrc(result)); }).catch(() => undefined);
    return () => { disposed = true; };
  }, [path]);
  return thumbnail ? <img src={thumbnail} alt="视频缩略图" /> : <span className="learning-video-thumbnail-placeholder">▶</span>;
}
export function VideoCard({ video, index, active, disabled, onSelect, onRename, onRemove }: {
  video: LearningReferenceVideo; index: number; active: boolean; disabled: boolean;
  onSelect: () => void; onRename: (name: string) => void; onRemove: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(video.name);
  const editingRef = useRef(false);
  const finishRename = (save: boolean) => {
    if (!editingRef.current) return;
    editingRef.current = false; setEditing(false);
    if (save && name.trim() && name.trim() !== video.name) onRename(name.trim());
  };
  return <div className={`learning-video-list-item ${active ? "active" : ""}`}>
    <button type="button" className="learning-video-list-select" aria-label={`选择视频 ${video.name}`} aria-pressed={active} title={video.name} disabled={disabled} onClick={onSelect}>
      <span className="learning-video-list-thumb"><VideoThumbnail path={video.path} /></span>
      <span className="learning-video-list-copy"><strong>{String(index + 1).padStart(2, "0")} · {video.name}</strong><small>{video.duration ? timeLabel(video.duration, video.frameRate) : "视频"}</small></span>
    </button>
    <div className="learning-video-card-actions">
      <button type="button" aria-label={`重命名视频 ${video.name}`} title="重命名" disabled={disabled} onClick={() => { setName(video.name); editingRef.current = true; setEditing(true); }}><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><path d="m15 5 4 4M4 20l4-1L20 7a2.8 2.8 0 0 0-4-4L4 15Z" /></svg></button>
      <button type="button" aria-label={`删除视频 ${video.name}`} title="删除参考记录，保留本地文件" disabled={disabled} onClick={onRemove}><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7" /></svg></button>
    </div>
    {editing && <input className="learning-video-rename" aria-label="视频显示名称" value={name} autoFocus onFocus={event => event.currentTarget.select()} onChange={event => setName(event.target.value)} onBlur={() => finishRename(true)} onKeyDown={event => {
      if (event.nativeEvent.isComposing) return;
      if (event.key === "Enter" || event.key === "Escape") { event.preventDefault(); finishRename(event.key === "Enter"); }
    }} />}
  </div>;
}
type Props = {
  projectId: string; reference?: LearningReferenceVideo; references: LearningReferenceVideo[]; analysis: string;
  onReferenceChange: (video?: LearningReferenceVideo) => void; onSelectReference: (video: LearningReferenceVideo) => void;
  onRenameReference: (path: string, name: string) => void; onRemoveReference: (path: string) => void;
  onAnalysisChange: (text: string) => void; onFlush: () => void;
  providerPicker: ReactNode; canAnalyze: boolean; directVideoReason: string;
  onAnalyze: (reference: LearningReferenceVideo, signal: AbortSignal, progress: (message: string) => void) => Promise<string>;
};

export function LearningVideoEditor(props: Props) {
  const [operation, setOperation] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const draft = props.reference?.draftShots;
  const [pending, setPending] = useState<{path: string; text: string}>();
  const latest = useRef(props); latest.current = props;
  useEffect(() => {
    const reference = props.reference;
    if (!reference || (reference.frameRate && Number.isFinite(reference.frameRate) && reference.frameRate > 0)) return;
    let disposed = false;
    void invoke<{ frameRate?: number } | null>("read_media_file_metadata", { path: reference.path }).then(metadata => {
      const frameRate = metadata?.frameRate;
      if (disposed || !frameRate || !Number.isFinite(frameRate) || frameRate <= 0 || latest.current.reference?.path !== reference.path) return;
      latest.current.onReferenceChange({ ...latest.current.reference, frameRate });
      latest.current.onFlush();
    }).catch(() => undefined);
    return () => { disposed = true; };
  }, [props.reference?.path]);
  const controller = useRef<AbortController>();
  const player = useRef<HTMLVideoElement>(null);
  const playbackSource = useRef<"main" | "shot">("main");
  const [timelineTime, setRawTimelineTime] = useState(0);
  const setTimelineTime = (time: number) => setRawTimelineTime(learningVideoFrameTime(time, latest.current.reference?.frameRate));
  const [mainPlaying, setMainPlaying] = useState(false);
  const [mainMuted, setMainMuted] = useState(false);
  const [mainPlaybackAnchor, setMainPlaybackAnchor] = useState(0);
  const [seekVersion, setSeekVersion] = useState(0);
  const ranges = draft ?? props.reference?.clips?.map(clip => ({ index: clip.shot, start: clip.start, end: clip.end })) ?? [];
  useEffect(() => { setTimelineTime(0); setMainPlaying(false); setMainPlaybackAnchor(0); playbackSource.current = "main"; }, [props.reference?.path]);
  useEffect(() => {
    if (!mainPlaying) return;
    let frame: number;
    const tick = () => { if (player.current && playbackSource.current === "main") setTimelineTime(player.current.currentTime); frame = requestAnimationFrame(tick); };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [mainPlaying]);
  const seek = (time: number) => {
    if (player.current && player.current.readyState >= 1) {
      player.current.pause();
      playbackSource.current = "main";
      player.current.currentTime = time === latest.current.reference?.duration ? time : learningVideoSeekTime(time, latest.current.reference?.frameRate);
      setTimelineTime(time);
      setSeekVersion(value => value + 1);
    }
  };
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; controller.current?.abort(); }; }, []);
  useEffect(() => { controller.current?.abort(); setPending(undefined); setError(""); setStatus(""); }, [props.reference?.path]);
  const progress = (message: string) => { if (mounted.current) setStatus(message); };
  const run = async (kind: string, task: (signal: AbortSignal) => Promise<void>) => {
    if (controller.current) return;
    const abort = new AbortController(); controller.current = abort;
    setOperation(kind); setError(""); setStatus("");
    try { await task(abort.signal); }
    catch (error) { if (mounted.current && !abort.signal.aborted) setError(String(error)); }
    finally { if (controller.current === abort) { controller.current = undefined; if (mounted.current) setOperation(null); } }
  };
  const saveResult = (reference: LearningReferenceVideo, result: ClipExtraction) => {
    if (!mounted.current || latest.current.reference?.path !== reference.path) return;
    latest.current.onReferenceChange({ ...latest.current.reference, duration: latest.current.reference.duration ?? result.duration, shots: result.shots, draftShots: undefined, clips: result.clips, detector: result.detector, frames: [], document: undefined, sceneStarts: [] });
    latest.current.onFlush(); setStatus(`已生成 ${result.clips.length} 个分镜片段，已加入素材库。`);
  };
  const saveDraft = (shots: LearningVideoShot[]) => {
    const reference = latest.current.reference; if (!reference) return;
    latest.current.onReferenceChange({ ...reference, draftShots: shots });
    latest.current.onFlush();
  };
  const importVideo = () => run("import", async signal => {
    const selected = await open({ multiple: true, filters: [{ name: "参考视频", extensions }] });
    if (!selected || signal.aborted) return;
    const paths = Array.isArray(selected) ? selected : [selected];
    if (paths.some(path => !extensions.includes(path.split(".").pop()?.toLowerCase() ?? ""))) throw Error("请选择 MP4、MOV、WebM 或 M4V 视频。");
    const imported = await invoke<Pick<LearningReferenceVideo, "path" | "originalPath" | "byteSize">[]>("import_local_media", { input: { projectId: props.projectId, paths } });
    if (imported.length !== paths.length || imported.some(video => !video.path)) throw Error("视频导入失败，请重新选择文件。");
    const frameRates = await Promise.all(imported.map(video => invoke<{ frameRate?: number } | null>("read_media_file_metadata", { path: video.path }).then(metadata => metadata?.frameRate).catch(() => undefined)));
    if (!signal.aborted) { imported.forEach((video, index) => {
      const frameRate = frameRates[index];
      latest.current.onReferenceChange({ ...video, frameRate: frameRate && Number.isFinite(frameRate) && frameRate > 0 ? frameRate : undefined, name: paths[index].split(/[\\/]/).pop() ?? "参考视频", analysis: "" });
    }); latest.current.onFlush(); }
  });
  const render = () => run("render", async signal => {
    const reference = latest.current.reference; if (!reference) return;
    let shots = reference.draftShots ?? reference.clips?.map(clip => ({ index: clip.shot, start: clip.start, end: clip.end }));
    if (shots === undefined) {
      progress("正在检测镜头切换…");
      const detected = await runLearningClipJob("detect_learning_video_clips", props.projectId, reference.path, signal, progress);
      if (signal.aborted || !mounted.current || latest.current.reference?.path !== reference.path) return;
      shots = detected.shots;
      latest.current.onReferenceChange({ ...latest.current.reference, duration: latest.current.reference.duration ?? detected.duration, draftShots: shots, detector: detected.detector });
      latest.current.onFlush();
    }
    if (!shots.length) { progress("没有待生成的分镜片段。"); return; }
    progress(`正在生成 ${shots.length} 个分镜片段…`);
    const result = await runLearningClipJob("render_learning_video_clips", props.projectId, reference.path, signal, progress, shots);
    saveResult(reference, result);
  });
  const analyze = () => run("analyze", async signal => {
    const snapshot = latest.current; if (!snapshot.reference || !snapshot.canAnalyze) return;
    if (snapshot.directVideoReason) throw Error(snapshot.directVideoReason);
    const reference = snapshot.reference;
    const text = (await snapshot.onAnalyze(reference, signal, progress)).trim();
    if (!text) throw Error("AI 未返回分析内容，原文本已保留。");
    if (signal.aborted || !mounted.current || latest.current.reference?.path !== reference.path) return;
    if (latest.current.analysis !== snapshot.analysis) setPending({ path: reference.path, text });
    else { latest.current.onAnalysisChange(text); latest.current.onFlush(); }
    setStatus("完整视频分析已完成。");
  });
  const split = () => {
    const index = ranges.findIndex(range => timelineTime > range.start + 0.001 && timelineTime < range.end - 0.001);
    if (index < 0) return;
    const range = ranges[index];
    saveDraft([...ranges.slice(0, index), { ...range, end: timelineTime }, { ...range, start: timelineTime }, ...ranges.slice(index + 1)].map((item, i) => ({ ...item, index: i + 1 })));
    setSeekVersion(value => value + 1);
  };
  const clearSegments = () => {
    const duration = latest.current.reference?.duration;
    if (controller.current || !duration || !Number.isFinite(duration) || duration <= 0) return;
    seek(timelineTime);
    playbackSource.current = "main";
    saveDraft([{ index: 1, start: 0, end: duration }]);
    setSeekVersion(value => value + 1);
    setError(""); setStatus("已清除分段，恢复为完整视频，可重新补切。");
  };
  const mergePrevious = () => {
    if (controller.current) return;
    const index = ranges.findIndex(range => timelineTime >= range.start && (timelineTime < range.end || timelineTime === props.reference?.duration && range.end === timelineTime));
    if (index <= 0 || ranges[index - 1].end !== ranges[index].start) return;
    saveDraft([...ranges.slice(0, index - 1), { ...ranges[index - 1], end: ranges[index].end }, ...ranges.slice(index + 1)].map((item, index) => ({ ...item, index: index + 1 })));
    setSeekVersion(value => value + 1);
  };
  const disabled = operation !== null;
  return <section className="story-theme-editor learning-video-editor" aria-label="视频学习与复刻">
    <div className="learning-video-layout"><aside className="learning-video-list" aria-label="参考视频列表"><div className="learning-video-list-heading"><strong>参考视频</strong><button type="button" className="cancel-button" disabled={disabled} onClick={() => void importVideo()}>导入视频</button></div>{props.references.length ? <div className="learning-video-list-items">{props.references.map((video, index) => <VideoCard key={video.path} video={video} index={index} active={video.path === props.reference?.path} disabled={disabled} onSelect={() => props.onSelectReference(video)} onRename={name => { props.onRenameReference(video.path, name); props.onFlush(); }} onRemove={() => { props.onRemoveReference(video.path); props.onFlush(); }} />)}</div> : <p className="learning-video-list-empty">导入视频后会按顺序排列</p>}</aside><main className="learning-video-main learning-video-top learning-video-workspace">
      <div className="learning-video-preview-wrap">{props.reference ? <div className="learning-video-preview"><video ref={player} key={props.reference.path} muted={mainMuted} playsInline preload="metadata" src={convertFileSrc(props.reference.path)} aria-label="参考视频播放器" onClick={event => { if (event.currentTarget.paused) void event.currentTarget.play(); else event.currentTarget.pause(); }} onTimeUpdate={event => { if (playbackSource.current === "main") setTimelineTime(event.currentTarget.currentTime); }} onSeeked={event => { if (playbackSource.current === "main") setTimelineTime(event.currentTarget.currentTime); }} onSeeking={event => { playbackSource.current = "main"; setSeekVersion(value => value + 1); setTimelineTime(event.currentTarget.currentTime); }} onPlay={event => { playbackSource.current = "main"; setMainPlaybackAnchor(event.currentTarget.currentTime); setMainPlaying(true); setSeekVersion(value => value + 1); }} onPause={() => setMainPlaying(false)} onEnded={() => setMainPlaying(false)} onError={() => setError("视频无法播放，请检查原文件。")} onLoadedMetadata={event => {
        const duration = event.currentTarget.duration;
        const reference = latest.current.reference;
        if (reference && Number.isFinite(duration) && duration > 0 && reference.path === props.reference?.path && Math.abs((reference.duration ?? 0) - duration) > 0.001) latest.current.onReferenceChange({ ...reference, duration });
      }} /><div className="learning-video-controls"><button type="button" aria-label={mainPlaying ? "暂停参考视频" : "播放参考视频"} title={mainPlaying ? "暂停" : "播放"} onClick={() => { const video = player.current; if (video) { if (video.paused) void video.play(); else video.pause(); } }}>{mainPlaying ? "Ⅱ" : "▶"}</button><span>{timeLabel(timelineTime, props.reference.frameRate)} / {timeLabel(props.reference.duration ?? 0, props.reference.frameRate)}</span><input type="range" aria-label="参考视频播放进度" min={0} max={props.reference.duration || 1} step="0.001" value={Math.min(timelineTime, props.reference.duration || 1)} onChange={event => { const video = player.current; if (video) video.currentTime = Number(event.target.value); }} /><button type="button" aria-label={mainMuted ? "开启参考视频声音" : "静音参考视频"} title={mainMuted ? "开启声音" : "静音"} onClick={() => setMainMuted(value => !value)}>{mainMuted ? "🔇" : "🔊"}</button><button type="button" aria-label="全屏参考视频" title="全屏" onClick={() => { if (player.current) void player.current.requestFullscreen(); }}>⛶</button></div></div> : <div className="learning-video-empty"><strong>导入参考视频</strong><span>支持 MP4、MOV、WebM、M4V</span><button type="button" className="primary-button" disabled={disabled} onClick={() => void importVideo()}>选择视频</button></div>}</div>
      <LearningClipPanel key={`clips:${props.reference?.path ?? "empty"}`} reference={props.reference} ranges={ranges} time={mainPlaying ? mainPlaybackAnchor : timelineTime} seekVersion={seekVersion} mainPlaying={mainPlaying}
        onPreviewStart={() => { playbackSource.current = "shot"; player.current?.pause(); }}
        onPreviewTime={time => { if (playbackSource.current === "shot") setTimelineTime(time); }} />
      <div className="learning-video-timeline-section">
        <div className="learning-timeline-toolbar"><div className="learning-shot-toolbar"><div><strong>分镜片段</strong><small>{draft ? `待生成 ${ranges.length} 个片段` : props.reference?.clips ? `已生成 ${ranges.length} 个片段` : "检测镜头切换，生成带原声的视频片段"}</small></div></div>
          <div className="learning-video-actions">
            <button type="button" className="primary-button" disabled={disabled || !props.reference || draft?.length === 0 || (!draft && props.reference?.clips?.length === 0)} title="首次自动检测镜头并生成片段；已有分镜时按当前切点生成" onClick={() => void render()}>生成全部片段</button>
          </div>
        </div>
        {props.reference && <LearningVideoTimeline key={`timeline:${props.reference.path}`} video={props.reference} ranges={ranges} time={timelineTime} busy={disabled} onSeek={seek} onClearSegments={clearSegments} onMergePrevious={mergePrevious} onSplit={split} />}
      </div>
      <div className="learning-video-content learning-video-analysis-panel">
      <div className="story-theme-toolbar learning-video-analysis-heading"><span><strong><label htmlFor="learning-video-analysis">视频分析与创意</label></strong><small>分析完整视频的画面、声音与叙事。</small></span><div className="learning-video-actions learning-video-analysis-actions">{props.providerPicker}<button type="button" className="primary-button framework-generate-button" disabled={disabled || !props.reference || !props.canAnalyze || !!props.directVideoReason} onClick={() => void analyze()}>分析视频</button></div></div>
      {props.directVideoReason && <p className="learning-video-hint">{props.directVideoReason}</p>}
      {error && <p className="form-error" role="alert">{error}</p>}{status && <p className="learning-video-hint" role="status">{status}</p>}{disabled && <button type="button" className="cancel-button" onClick={() => { controller.current?.abort(); setStatus(operation === "analyze" ? "正在停止视频分析，原文本将保留…" : "正在停止，已有片段将保留…"); }}>停止</button>}
      <div className="story-theme-field"><textarea id="learning-video-analysis" value={props.analysis} onChange={event => props.onAnalysisChange(event.target.value)} onBlur={props.onFlush} placeholder="分析视频的主题、创意、风格和表达方式......" /></div>
      {pending && pending.path === props.reference?.path && <div className="learning-video-pending" role="status"><p>分析已完成，你在分析期间修改了文本。</p><textarea aria-label="待应用的视频分析" value={pending.text} readOnly /><div className="learning-video-actions"><button type="button" onClick={() => { props.onAnalysisChange(pending.text); props.onFlush(); setPending(undefined); }}>使用此分析替换文本</button><button type="button" onClick={() => setPending(undefined)}>保留当前文本</button></div></div>}
      </div>
    </main></div>
  </section>;
}
