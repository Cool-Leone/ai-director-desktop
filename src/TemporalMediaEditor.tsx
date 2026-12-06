import React, { useEffect, useRef, useState } from "react";
import { learningVideoTimecode } from "./learningVideoTimecode";
import { appendMediaEdit, defaultMediaEditSettings, mediaEditError, type MediaEditDocument, type MediaEditSettings } from "./mediaEditing";
import type { EditableImage } from "./ImageEditingDialog";

type Props = {
  asset: EditableImage; assets: EditableImage[]; editing: boolean;
  save: (source: EditableImage, document: MediaEditDocument) => Promise<EditableImage>;
  resolveSource: (source: EditableImage) => Promise<string>;
  waveform: (source: EditableImage) => Promise<number[]>;
  screenshot: (name: string, dataUrl: string) => Promise<void>;
  onGuard: (busy: boolean, failed: boolean) => void;
  onDisplayed: (asset: EditableImage) => void;
  onAttach: (asset: EditableImage) => Promise<void>;
};
export function TemporalMediaEditor(props: Props) {
  const [document, setDocument] = useState<MediaEditDocument | null>(null), docRef = useRef<MediaEditDocument | null>(null);
  const [settings, setSettings] = useState<MediaEditSettings | null>(null), settingsRef = useRef<MediaEditSettings | null>(null);
  const [duration, setDuration] = useState(0), [peaks, setPeaks] = useState<number[]>([]), [displayed, setDisplayed] = useState(props.asset);
  const [status, setStatus] = useState(""), [error, setError] = useState(""), [loading, setLoading] = useState(true), [retry, setRetry] = useState(0);
  const [saving, setSaving] = useState(false);
  const sourceRef = useRef(props.asset), mediaRef = useRef<HTMLMediaElement | null>(null), pending = useRef(0), queue = useRef<Promise<void>>(Promise.resolve());
  const propsRef = useRef(props); propsRef.current = props;
  useEffect(() => {
    let cancelled = false;
    const saved = props.asset.mediaEdit;
    const source = props.assets.find(asset => asset.id === saved?.sourceId) ?? props.asset; sourceRef.current = source;
    setLoading(true); setError("");
    const probe = window.document.createElement(props.asset.kind === "audio" ? "audio" : "video");
    probe.preload = "metadata";
    void props.resolveSource(source).then(url => new Promise<{length: number; url: string}>((resolve, reject) => {
      probe.onloadedmetadata = () => Number.isFinite(probe.duration) && probe.duration > 0 ? resolve({length: probe.duration, url}) : reject(new Error("素材时长无效。"));
      probe.onerror = () => reject(new Error("无法播放素材，请检查文件格式。")); probe.src = url;
    })).then(async ({length, url}) => {
      if (cancelled) return;
      const doc = saved ?? { sourceId: source.id, copyId: `media-edit-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`, history: [defaultMediaEditSettings(length)], cursor: 0 };
      docRef.current = doc; setDocument(doc); settingsRef.current = doc.history[doc.cursor]; setSettings(doc.history[doc.cursor]); setDuration(length);
      const copy = propsRef.current.assets.find(asset => asset.id === doc.copyId);
      const preview = copy ?? props.asset;
      const previewUrl = preview.id === source.id ? url : await propsRef.current.resolveSource(preview);
      if (cancelled) return;
      const readable = { ...preview, url: previewUrl }; setDisplayed(readable); propsRef.current.onDisplayed(readable); setLoading(false);
      if (props.asset.kind === "audio") void propsRef.current.waveform(source).then(values => { if (!cancelled) setPeaks(values); }).catch(reason => { if (!cancelled) setError(`波形读取失败：${String(reason)}`); });
    }).catch(reason => { if (!cancelled) { setError(String(reason)); setLoading(false); setDocument(null); setSettings(null); docRef.current = null; } });
    return () => { cancelled = true; probe.pause(); probe.removeAttribute("src"); probe.load(); };
  }, [retry]);
  const saveDocument = (next: MediaEditDocument) => {
    docRef.current = next; setDocument(next); settingsRef.current = next.history[next.cursor]; setSettings(next.history[next.cursor]);
    pending.current++; setSaving(true); props.onGuard(true, false); setStatus("保存中…"); setError("");
    queue.current = queue.current.catch(() => undefined).then(() => propsRef.current.save(sourceRef.current, next)).then(result => {
      setDisplayed(result); propsRef.current.onDisplayed(result); setStatus("已保存");
    }).catch(reason => { setError(`自动保存失败：${String(reason)}`); setStatus("保存失败"); throw reason; }).finally(() => {
      pending.current--; setSaving(pending.current > 0); if (pending.current) setStatus("保存中…");
    });
    void queue.current.then(() => { if (!pending.current) propsRef.current.onGuard(false, false); }, () => { if (!pending.current) propsRef.current.onGuard(false, true); });
  };
  const change = (patch: Partial<MediaEditSettings>) => { if (settingsRef.current) { settingsRef.current = { ...settingsRef.current, ...patch }; setSettings(settingsRef.current); } };
  const commit = () => {
    const doc = docRef.current, value = settingsRef.current;
    if (!doc || !value) return;
    if (JSON.stringify(value) === JSON.stringify(doc.history[doc.cursor])) { if (status !== "保存失败") { setError(""); props.onGuard(pending.current > 0, false); } return; }
    const reason = mediaEditError(value, duration);
    if (reason) { setError(reason); props.onGuard(false, true); return; }
    saveDocument(appendMediaEdit(doc, value));
  };
  const action = (patch: Partial<MediaEditSettings>) => { change(patch); commit(); };
  const screenshot = async () => {
    const video = mediaRef.current as HTMLVideoElement | null;
    if (!video?.videoWidth || !video.videoHeight) return;
    if (saving) return; setSaving(true); props.onGuard(true, false);
    try { const canvas = window.document.createElement("canvas"); canvas.width = video.videoWidth; canvas.height = video.videoHeight; canvas.getContext("2d")!.drawImage(video, 0, 0); await props.screenshot(`${props.asset.name} · 截图`, canvas.toDataURL("image/png")); setStatus("截图已保存到素材库"); }
    catch (reason) { setError(String(reason)); } finally { setSaving(pending.current > 0); props.onGuard(pending.current > 0, status === "保存失败"); }
  };
  const numberField = (label: string, key: "start" | "end" | "speed" | "volumeDb" | "fadeIn" | "fadeOut", min: number, max: number, step = .1) => <label>{label}<input type="number" aria-label={label} min={min} max={max} step={step} value={settings?.[key] ?? 0} disabled={!settings || loading || saving} onChange={e => change({ [key]: Number(e.target.value) })} onBlur={commit} onKeyDown={e => { if (e.key === "Enter") e.currentTarget.blur(); }} /></label>;
  return <main className="image-workbench-center temporal-media-editor">
    {props.editing && <div className="image-edit-tools temporal-edit-tools">
      {numberField("起点（秒）", "start", 0, duration)}{numberField("终点（秒）", "end", 0, duration)}{numberField("速度（倍）", "speed", .25, 4, .25)}{numberField("音量（dB）", "volumeDb", -60, 12, 1)}
      {props.asset.kind === "audio" && <>{numberField("淡入（秒）", "fadeIn", 0, duration)}{numberField("淡出（秒）", "fadeOut", 0, duration)}</>}
      {props.asset.kind === "video" && <><button disabled={!settings || loading || saving} onClick={() => action({ rotation: ((settings?.rotation ?? 0) + 90) % 360 })}>旋转</button><button disabled={!settings || loading || saving} onClick={() => action({ flip: !settings?.flip })}>翻转</button><button disabled={loading || saving} onClick={() => void screenshot()}>截图</button></>}
      <button disabled={!document?.cursor || loading || saving} onClick={() => document && saveDocument({ ...document, cursor: document.cursor - 1 })}>撤销</button><button disabled={!document || loading || saving || document.cursor >= document.history.length - 1} onClick={() => document && saveDocument({ ...document, cursor: document.cursor + 1 })}>重做</button><button disabled={!document?.cursor || loading || saving} onClick={() => { if (document && window.confirm("恢复原始素材会撤销全部编辑。是否继续？")) saveDocument({ ...document, cursor: 0 }); }}>恢复原始素材</button>
    </div>}
    {props.editing && props.asset.kind === "video" && settings && <div className="temporal-crop-controls"><span>画面裁切（原始画面的百分比）</span>{([['左边', 'x'], ['顶部', 'y'], ['宽度', 'width'], ['高度', 'height']] as const).map(([label,key]) => <label key={key}>{label}<input aria-label={`裁切${label}`} type="number" disabled={loading || saving} min={0} max={100} step={1} value={Math.round(settings.crop[key] * 10000) / 100} onChange={e => change({ crop: { ...settings.crop, [key]: Number(e.target.value) / 100 } })} onBlur={commit} onKeyDown={e => { if (e.key === "Enter") e.currentTarget.blur(); }} /></label>)}<button disabled={loading || saving} onClick={() => action({ crop: { x: 0, y: 0, width: 1, height: 1 } })}>重置裁切</button></div>}
    {error && <div className="image-workbench-error" role="alert">{error}{status === "保存失败" && <button onClick={() => docRef.current && saveDocument(docRef.current)}>重试保存</button>}{!document && <button onClick={() => setRetry(retry + 1)}>重新读取</button>}</div>}
    <div className="temporal-media-stage">{loading ? <p>正在读取素材…</p> : props.asset.kind === "video" ? <video ref={node => { mediaRef.current = node; }} src={displayed.url} controls preload="metadata" onError={() => setError("视频无法播放，请检查文件。 ")} /> : <div className="temporal-audio-player"><strong>{props.asset.name}</strong><div className="temporal-waveform" aria-label="原始音频波形"><svg viewBox="0 0 512 120" preserveAspectRatio="none">{peaks.map((peak,index) => <line key={index} x1={(index+.5)*512/peaks.length} x2={(index+.5)*512/peaks.length} y1={60-Math.max(1,peak*56)} y2={60+Math.max(1,peak*56)} stroke="currentColor" strokeWidth="1.5" />)}{settings && <rect x={settings.start/duration*512} y="0" width={(settings.end-settings.start)/duration*512} height="120" fill="rgba(64,140,235,.18)" stroke="#868686" />}</svg></div><small>原始音频波形 · 高亮区域为截取范围</small><audio ref={node => { mediaRef.current = node; }} src={displayed.url} controls preload="metadata" onError={() => setError("音频无法播放，请检查文件。 ")} /></div>}</div>
    <footer><span>{status || "原始素材保留"}{settings && ` · 原始 ${learningVideoTimecode(duration)} · 编辑后 ${learningVideoTimecode((settings.end-settings.start)/settings.speed)}`}</span>{props.editing && <><span>修改数值后离开输入框自动保存</span><button disabled={loading || saving} draggable={!loading && !saving} onDragStart={e => { e.dataTransfer.setData("application/x-aidy-image", displayed.id); e.dataTransfer.effectAllowed = "copy"; }} onClick={() => void props.onAttach(displayed).catch(reason => setError(String(reason)))}>添加为附件 · 可拖入对话</button></>}</footer>
  </main>;
}
