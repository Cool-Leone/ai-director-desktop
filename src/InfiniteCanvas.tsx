import { canvasVideoImageInputs, organizeReferenceCanvas, resolveCanvasNodePrompt } from "./infiniteCanvasFlow";
import { useEffect, useImperativeHandle, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import type { CanvasVideoImageInput, ReferenceAudioProvider, ReferenceCanvas2d, ReferenceCanvasGenerationType, ReferenceCanvasItem, ReferenceImageProvider, StoryboardReferenceMedia } from "./canvasTypes";
import { addGeneratedVideo, patchReferenceCanvasDraftVideo, readReferenceCanvasDraft, referenceCanvasDraftKey, videoHistory, writeReferenceCanvasDraft } from "./infiniteCanvasDraft";
import { ReferenceFlowCanvas } from "./InfiniteCanvasFlowView";
import { removeCanvasReference } from "./infiniteCanvasFlow";
import { Handle, Position, useViewport } from "@xyflow/react";
import { imageQualityOptions, imageRatioOptions, type ImageGenerationParameters, type ImageSizeOption } from "./imageGenerationOptions";
import { VideoGenerationSettingsPanel, type VideoSettingsProvider } from "./VideoGenerationSettingsPanel";
import { normalizedVideoResolution, type VideoResolution } from "./VideoGenerationSettings";
import { normalizeGradioVideoSettings } from "./gradioVideoSizes";
import { createPortal } from "react-dom";
import { MusicSettingsPanel } from "./MusicSettings";
import { defaultMusicParameters } from "./musicParameters";
import { CustomPromptPicker } from "./CustomPromptLibraryPanel";
import type { CustomPromptLibrary } from "./customPromptLibrary";

export const flushReferenceCanvasEvent = "aidy:flush-infinite-canvas";
export type CanvasPoint = { x: number; y: number };
export type ReferenceCanvasHandle = { addAsset: (id: string, point?: CanvasPoint, imported?: boolean) => void; addNode: (type: ReferenceCanvasGenerationType | "text", point: CanvasPoint) => void; toCanvasPoint: (x: number, y: number) => CanvasPoint | undefined };
const clampZoom = (zoom: number) => Math.max(.01, Math.min(64, zoom));
const defaultZoom = .5;
type CanvasVideoTask = { running: boolean; error?: string; path?: string };
const videoTasks = new Map<string, CanvasVideoTask>();
const activeVideoCanvases = new Map<string, number>();
const videoTaskEvent = "aidy:infinite-canvas-video-task";
const videoTaskKey = (projectId: string, id: string) => JSON.stringify([projectId, id]);

const generationDefaults: Record<ReferenceCanvasGenerationType, Pick<ReferenceCanvasItem, "label" | "model" | "aspect" | "resolution" | "duration" | "voice" | "prompt" | "audioFormat" | "audioSampleRate" | "audioSpeechRate" | "audioLoudnessRate" | "audioPitchRate" | "audioSpeaker">> = {
  "image-generation": { label: "图片", model: "Seedream 5.0 Lite", aspect: "", resolution: "", prompt: "" },
  "video-generation": { label: "视频", model: "即梦 Seedance 2.0 mini", aspect: "16:9", resolution: "720P", duration: "4s", prompt: "" },
  "audio-generation": { label: "音频", model: "Seed TTS", prompt: "", audioFormat: "mp3", audioSampleRate: 44100, audioSpeechRate: 0, audioLoudnessRate: 0, audioPitchRate: 0, audioSpeaker: "" },
};

function CanvasPromptPickerButton({ library, input, value, onInsert, disabled, target }: { library: CustomPromptLibrary; input: RefObject<HTMLTextAreaElement>; value: string; onInsert: (value: string) => void; disabled: boolean; target: string }) {
  const [open, setOpen] = useState(false);
  const insertion = useRef(0);
  return <><button type="button" className="canvas-prompt-picker nodrag" aria-label={`选择预设提示词，插入${target}`} title={`选择预设提示词，插入${target}`} aria-haspopup="dialog" aria-expanded={open} disabled={disabled} onClick={() => { insertion.current = input.current?.selectionStart ?? value.length; setOpen(true); }}><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="7" y="3" width="14" height="17" rx="2" /><path d="M7 7H5a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h11M11 8h6M11 12h6M11 16h3" /></svg></button>{open && <CustomPromptPicker library={library} targetLabel={target} title="选择预设提示词" selectLabel={`插入${target}`} onClose={() => setOpen(false)} onSelect={prompt => { const position = Math.min(insertion.current, value.length); onInsert(value.slice(0, position) + prompt.content + value.slice(position)); setOpen(false); setTimeout(() => { input.current?.focus(); input.current?.setSelectionRange(position + prompt.content.length, position + prompt.content.length); }, 0); }} />}</>;
}

function generationTitle(type: ReferenceCanvasGenerationType) {
  return type === "image-generation" ? "图片" : type === "video-generation" ? "视频" : "音频";
}

function CanvasImageIcon({ size = 20 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="8" cy="9" r="1.5" /><path d="m4 17 5-5 4 4 3-3 4 4" /></svg>;
}

function CanvasVideoIcon({ size = 20 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="6" width="13" height="12" rx="2" /><path d="m16 10 5-3v10l-5-3z" /></svg>;
}

function CanvasAudioIcon({ size = 20 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 18V5l11-2v13" /><circle cx="6" cy="18" r="3" /><circle cx="17" cy="16" r="3" /></svg>;
}

function CanvasExpandIcon() {
  return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M8 3H5a2 2 0 0 0-2 2v3M16 3h3a2 2 0 0 1 2 2v3M21 16v3a2 2 0 0 1-2 2h-3M3 16v3a2 2 0 0 0 2 2h3" /><path d="M8 8 3 3M16 8l5-5M8 16l-5 5M16 16l5 5" /></svg>;
}

function CanvasCloseIcon() {
  return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>;
}

function AssetCanvasHeading({ name, kind, disabled, onRename, onRemove }: { name: string; kind: StoryboardReferenceMedia["kind"]; disabled: boolean; onRename: (name: string) => void; onRemove: () => void }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(name);
  const input = useRef<HTMLInputElement>(null);
  const finished = useRef(false);
  useEffect(() => { if (!editing) setDraft(name); }, [editing, name]);
  useEffect(() => { if (editing) { const timer = setTimeout(() => { input.current?.focus(); input.current?.select(); }, 0); return () => clearTimeout(timer); } }, [editing]);
  function finish() {
    if (finished.current) return;
    finished.current = true;
    const next = draft.trim();
    setEditing(false);
    if (!disabled && next && next !== name) onRename(next);
    else setDraft(name);
  }
  function cancel() { finished.current = true; setDraft(name); setEditing(false); }
  return <div className="canvas-generation-heading reference-canvas-card-heading">
    <div className="canvas-generation-title nodrag" title={editing ? undefined : "双击重命名"} onDoubleClick={event => { event.stopPropagation(); if (!disabled) { finished.current = false; setEditing(true); } }}>
      {editing ? <input ref={input} className="canvas-generation-title-input nodrag" aria-label="重命名素材节点" value={draft} maxLength={120} onChange={event => setDraft(event.target.value)} onBlur={finish} onKeyDown={event => { if (event.nativeEvent.isComposing) return; if (event.key === "Enter") { event.preventDefault(); finish(); } else if (event.key === "Escape") { event.preventDefault(); cancel(); } }} /> : <>{kind === "video" ? <CanvasVideoIcon /> : kind === "audio" ? <CanvasAudioIcon /> : <CanvasImageIcon />}<span>{name}</span></>}
    </div>
    <span className="canvas-generation-heading-actions"><button type="button" className="canvas-generation-delete nodrag" disabled={disabled} aria-label={`从画布移除 ${name}`} title="从画布移除" onClick={onRemove}>×</button></span>
  </div>;
}

function GenerationCanvasNode({ promptLibrary, item, selected, disabled, onPatch, onRemove, onGenerateImage, onGenerateVideo, onGenerateAudio, onCaptureVideo, onAddCapture, videoTask, imageProviders, activeImageProviderId, imageSettingsError, videoProviders, activeVideoProviderId, gradioVideoDefaults, audioProviders, activeAudioProviderId, assets, canvas }: { promptLibrary: CustomPromptLibrary; canvas: ReferenceCanvas2d; item: ReferenceCanvasItem; selected: boolean; disabled: boolean; onPatch: (patch: Partial<ReferenceCanvasItem>) => void; onRemove: () => void; onGenerateImage?: (prompt: string, providerId: string, settings: ImageGenerationParameters, referenceIds: string[]) => Promise<string>; onGenerateVideo: (item: ReferenceCanvasItem) => void; onGenerateAudio: (item: ReferenceCanvasItem) => Promise<string>; onCaptureVideo: (path: string, time: number) => Promise<string>; onAddCapture: (assetId: string, x: number, y: number) => void; videoTask?: CanvasVideoTask; imageProviders: ReferenceImageProvider[]; activeImageProviderId: string; imageSettingsError: (providerId: string, settings: ImageGenerationParameters) => string | null; videoProviders: VideoSettingsProvider[]; activeVideoProviderId: string; gradioVideoDefaults: ReturnType<typeof normalizeGradioVideoSettings>; audioProviders: ReferenceAudioProvider[]; activeAudioProviderId: string; assets: StoryboardReferenceMedia[] }) {
  const { zoom } = useViewport();
  const type = item.type as ReferenceCanvasGenerationType;
  const title = generationTitle(type);
  const [editingLabel, setEditingLabel] = useState(false);
  const [referencePickerOpen, setReferencePickerOpen] = useState(false);
  const [videoProviderOpen, setVideoProviderOpen] = useState(false);
  const [videoSettingsOpen, setVideoSettingsOpen] = useState(false);
  const [videoHistoryOpen, setVideoHistoryOpen] = useState(false);
  const [capturingVideoFrame, setCapturingVideoFrame] = useState(false);
  const [captureError, setCaptureError] = useState("");
  const videoRef = useRef<HTMLVideoElement>(null);
  const [audioProviderOpen, setAudioProviderOpen] = useState(false);
  const [audioSettingsOpen, setAudioSettingsOpen] = useState(false);
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [promptDraft, setPromptDraft] = useState(item.prompt ?? "");
  const [generating, setGenerating] = useState(false);
  const generatingRef = useRef(false);
  const [generationError, setGenerationError] = useState("");
  const promptInput = useRef<HTMLTextAreaElement>(null);
  const lyricsInput = useRef<HTMLTextAreaElement>(null);
  const [audioPromptTarget, setAudioPromptTarget] = useState<"prompt" | "lyrics">("prompt");
  useEffect(() => { if (document.activeElement !== promptInput.current) setPromptDraft(item.prompt ?? ""); }, [item.prompt]);
  const mentionRange = useRef({ start: 0, end: 0 });
  const references = (item.referenceIds ?? []).map(id => assets.find(asset => asset.id === id)).filter((asset): asset is StoryboardReferenceMedia => Boolean(asset));
  const videoNodeImages = type === "video-generation" ? canvasVideoImageInputs(canvas, item) : [];
  const removeVideoReference = (id: string, node: boolean) => {
    const allIds = [...(item.referenceIds ?? []), ...videoNodeImages.map(image => image.id)];
    const updated = removeCanvasReference({ ...item, referenceIds: allIds, prompt: promptDraft }, id);
    setPromptDraft(updated.prompt ?? "");
    set({ prompt: updated.prompt, ...(node ? { inputNodeIds: (item.inputNodeIds ?? []).filter(source => source !== id) } : { referenceIds: (item.referenceIds ?? []).filter(source => source !== id) }) });
  };
  const insertMention = (index: number) => {
    const input = promptInput.current;
    const prompt = promptDraft;
    const start = mentionQuery === null ? input?.selectionStart ?? prompt.length : mentionRange.current.start;
    const end = mentionQuery === null ? input?.selectionEnd ?? prompt.length : mentionRange.current.end;
    const token = `@图${index + 1} `;
    const next = prompt.slice(0, start) + token + prompt.slice(end);
    setPromptDraft(next);
    set({ prompt: next });
    setMentionQuery(null);
    requestAnimationFrame(() => { input?.focus(); input?.setSelectionRange(start + token.length, start + token.length); });
  };
  const [labelDraft, setLabelDraft] = useState(item.label ?? title);
  const labelInput = useRef<HTMLInputElement>(null);
  const labelCommitStarted = useRef(false);
  const isAudio = type === "audio-generation";
  const promptLabel = isAudio ? "音频生成话术" : `${title}生成提示词`;
  const placeholder = isAudio ? "请输入音频内容或音乐描述" : `上传参考图、输入文字或 @ 主体，描述你想生成的${title}`;
  const set = (patch: Partial<ReferenceCanvasItem>) => { if (!disabled) onPatch(patch); };
  useEffect(() => { if (!editingLabel) setLabelDraft(item.label ?? title); }, [editingLabel, item.label, title]);
  useEffect(() => { if (editingLabel) { const timer = setTimeout(() => { labelInput.current?.focus(); labelInput.current?.select(); }, 0); return () => clearTimeout(timer); } }, [editingLabel]);
  function finishLabel() {
    if (labelCommitStarted.current) return;
    labelCommitStarted.current = true;
    const next = labelDraft.trim();
    setEditingLabel(false);
    if (!disabled && next && next !== (item.label ?? title)) onPatch({ label: next });
    else setLabelDraft(item.label ?? title);
  }
  function cancelLabel() {
    labelCommitStarted.current = true;
    setLabelDraft(item.label ?? title);
    setEditingLabel(false);
  }
  const providerId = item.providerId ?? activeImageProviderId;
  const provider = imageProviders.find(service => service.id === providerId);
  const ratio = item.aspect === "智能比例" ? "" : item.aspect ?? "";
  const quality = item.resolution ?? "";
  const validQuality = imageQualityOptions.includes(quality as ImageSizeOption);
  const settings = { ratio, imageSize: validQuality ? quality as ImageSizeOption : "" as ImageSizeOption };
  const settingsError = !validQuality ? `旧质量设置 ${quality} 不受支持，请重新选择质量。` : imageSettingsError(providerId, settings);
  const videoProviderId = item.providerId ?? activeVideoProviderId;
  const videoProvider = videoProviders.find(service => service.id === videoProviderId);
  const audioProviderId = item.providerId ?? activeAudioProviderId;
  const audioProvider = audioProviders.find(service => service.id === audioProviderId);
  const isLocalMusic = Boolean(audioProvider?.localUnified);
  const musicMode = item.musicMode ?? "instrumental";
  const musicParameters = { duration: item.musicDuration ?? defaultMusicParameters.duration, seed: item.musicSeed ?? defaultMusicParameters.seed, steps: item.musicSteps ?? defaultMusicParameters.steps, tokens: item.musicTokens ?? defaultMusicParameters.tokens, durationMode: item.musicDurationMode ?? defaultMusicParameters.durationMode, tokensMode: item.musicTokensMode ?? defaultMusicParameters.tokensMode };
  const videoResolution: VideoResolution = normalizedVideoResolution(item.resolution);
  const gradioSettings = normalizeGradioVideoSettings(item.gradioRatio ?? gradioVideoDefaults.ratio, item.gradioSizeIndex ?? gradioVideoDefaults.sizeIndex, item.gradioSteps ?? gradioVideoDefaults.steps, item.gradioEngine ?? gradioVideoDefaults.engine, item.gradioLowresScale ?? gradioVideoDefaults.lowresScale, item.gradioTransitionStep ?? gradioVideoDefaults.transitionStep);
  const generate = async () => {
    if (generatingRef.current || !onGenerateImage) return;
    generatingRef.current = true; setGenerating(true); setGenerationError("");
    try { onPatch({ generatedImagePath: await onGenerateImage(resolveCanvasNodePrompt(canvas, item, promptDraft), providerId, settings, item.referenceIds ?? []) }); }
    catch (error) { setGenerationError(String(error)); }
    finally { generatingRef.current = false; setGenerating(false); }
  };
  const generateAudio = async () => {
    if (generatingRef.current) return;
    generatingRef.current = true; setGenerating(true); setGenerationError("");
    try {
      const textInputs: string[] = [];
      let musicAudioPath = "";
      if (isLocalMusic) for (const id of item.inputNodeIds ?? []) {
        const source = canvas.items.find(entry => entry.id === id);
        const asset = assets.find(entry => entry.id === id);
        if (source?.type === "text") {
          if (!source.text?.trim()) throw new Error("上游歌词文本为空，请先填写文本。");
          textInputs.push(source.text.trim());
        } else {
          const path = source?.type === "audio-generation" ? source.generatedAudioPath : !source?.type && asset?.kind === "audio" ? (asset.localPath || asset.originalPath || asset.url) : undefined;
          if (!path) throw new Error("请连接可用的歌词文本或音频素材。");
          if (musicMode !== "cover") throw new Error("只有歌曲翻唱模式支持音频输入。");
          if (musicAudioPath) throw new Error("歌曲翻唱只能连接一个原音频。");
          musicAudioPath = path;
        }
      }
      const prompt = isLocalMusic ? (musicMode === "instrumental" ? [...textInputs, promptDraft.trim()].filter(Boolean).join("\n\n") : promptDraft.trim()) : resolveCanvasNodePrompt(canvas, item, promptDraft);
      onPatch({ generatedAudioPath: await onGenerateAudio({ ...item, prompt, providerId: audioProviderId, musicLyrics: [item.musicLyrics?.trim(), ...textInputs].filter(Boolean).join("\n\n"), musicAudioPath }) });
    }
    catch (error) { setGenerationError(String(error)); }
    finally { generatingRef.current = false; setGenerating(false); }
  };
  const history = videoHistory(item).sort((a, b) => b.createdAt - a.createdAt);
  const captureVideoFrame = async () => {
    const video = videoRef.current;
    if (capturingVideoFrame) return;
    if (!video || !item.generatedVideoPath || !video.videoWidth || !video.videoHeight || video.readyState < 2 || video.seeking) { setCaptureError("视频画面尚未准备好，请稍后重试。"); return; }
    setCapturingVideoFrame(true);
    setCaptureError("");
    try {
      const assetId = await onCaptureVideo(item.generatedVideoPath, video.currentTime);
      onAddCapture(assetId, item.x + 396, item.y);
    } catch (error) { setCaptureError(`截图失败：${String(error)}`); }
    finally { setCapturingVideoFrame(false); }
  };
  if (type === "image-generation") return <article className={`canvas-generation-node canvas-image-generation-node${selected ? " is-selected" : ""}`} data-generation-id={item.id} data-generation-kind={type}>
    <div className="canvas-generation-heading"><div className="canvas-generation-title nodrag" onDoubleClick={event => { event.stopPropagation(); if (!disabled) { labelCommitStarted.current = false; setEditingLabel(true); } }} title={editingLabel ? undefined : "双击重命名"}>{editingLabel ? <input ref={labelInput} className="canvas-generation-title-input nodrag" aria-label="重命名图片节点" value={labelDraft} maxLength={120} onChange={event => setLabelDraft(event.target.value)} onBlur={finishLabel} onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); finishLabel(); } else if (event.key === "Escape") { event.preventDefault(); cancelLabel(); } }} /> : <><CanvasImageIcon /><span>{item.label ?? title}</span></>}</div><span className="canvas-generation-heading-actions"><button className="canvas-generation-delete nodrag" type="button" disabled={disabled || generating} aria-label="删除图片生成节点" title="删除节点" onClick={onRemove}>×</button></span></div>
    <div className="canvas-image-generation-preview" aria-label={item.generatedImagePath ? "图片预览" : "图片预览，暂无图片"}>
      {item.generatedImagePath ? <img src={convertFileSrc(item.generatedImagePath)} alt="生成的图片" style={{ width: "100%", height: "100%", position: "absolute", inset: 0, objectFit: "contain" }} /> : <><span className="canvas-image-generation-empty" aria-hidden="true">▧</span><span>暂无图片</span></>}
      {generating && <span role="status" style={{ position: "absolute", bottom: 8, background: "#222", padding: "4px 8px" }}>正在生成图片…</span>}
      <Handle type="target" position={Position.Left} id="image-input" className="canvas-generation-port canvas-generation-port-left canvas-image-input nodrag" aria-label="图片生成输入连接点" isConnectable={!disabled} isConnectableStart={false}>+</Handle><Handle type="source" position={Position.Right} id="image-output" className="canvas-generation-port canvas-generation-port-right nodrag" aria-label="输出连接点" isConnectable={!disabled} isConnectableEnd={false}>+</Handle>
    </div>
    {selected && <div className="canvas-image-generation-editor nodrag" style={{ "--reference-control-scale": Math.min(1, 1 / zoom) } as CSSProperties}>
      <div className="canvas-image-references nowheel"><button type="button" className="canvas-reference-add" disabled={disabled} aria-label="添加参考图" title="添加参考图" onClick={() => setReferencePickerOpen(value => !value)}>+</button>{references.map((asset, index) => <div className="canvas-reference-card" key={asset.id}><button type="button" title={`插入 @图${index + 1} · ${asset.name}`} onClick={() => insertMention(index)}><img src={asset.thumbnailPath || asset.localPath || asset.originalPath ? convertFileSrc(asset.thumbnailPath || asset.localPath || asset.originalPath!) : asset.url} alt={asset.name} /><span>{index + 1}</span></button><button type="button" className="canvas-reference-remove" aria-label={`移除参考图 ${asset.name}`} onClick={() => set(removeCanvasReference(item, asset.id))}>×</button></div>)}</div>
      {referencePickerOpen && <div className="canvas-reference-picker nowheel" role="dialog" aria-label="选择参考图">{assets.filter(asset => asset.kind === "image").map(asset => <button type="button" key={asset.id} disabled={(item.referenceIds ?? []).includes(asset.id)} onClick={() => { set({ referenceIds: [...(item.referenceIds ?? []), asset.id] }); setReferencePickerOpen(false); }}><img src={asset.thumbnailPath || asset.localPath || asset.originalPath ? convertFileSrc(asset.thumbnailPath || asset.localPath || asset.originalPath!) : asset.url} alt="" /><span>{asset.name}</span></button>)}{!assets.some(asset => asset.kind === "image") && <span>暂无图片素材</span>}</div>}
      {mentionQuery !== null && references.length > 0 && <div className="canvas-reference-mentions nowheel">{references.map((asset, index) => ({ asset, index })).filter(({ asset, index }) => `图${index + 1}`.includes(mentionQuery) || asset.name.includes(mentionQuery)).map(({ asset, index }) => <button type="button" key={asset.id} onMouseDown={event => event.preventDefault()} onClick={() => insertMention(index)}>@图{index + 1} · {asset.name}</button>)}</div>}
      <textarea ref={promptInput} className="canvas-generation-prompt nowheel" aria-label={promptLabel} placeholder="描述你想生成的图片" value={promptDraft} disabled={disabled} onChange={event => { const input = event.currentTarget; const before = input.value.slice(0, input.selectionStart); const at = before.lastIndexOf("@"); if (at >= 0 && !/\s/.test(before.slice(at + 1))) { mentionRange.current = { start: at, end: input.selectionStart }; setMentionQuery(before.slice(at + 1)); } else setMentionQuery(null); setPromptDraft(input.value); set({ prompt: input.value }); }} onKeyDown={event => { if (event.key === "Escape") setMentionQuery(null); }} />
      <footer className="canvas-generation-controls">
        <CanvasPromptPickerButton library={promptLibrary} input={promptInput} value={promptDraft} target="图片提示词" disabled={disabled || generating} onInsert={value => { setPromptDraft(value); set({ prompt: value }); }} />
        <select aria-label="图片供应商" title={provider ? `${provider.name}${provider.model ? ` · ${provider.model}` : ""}` : "请选择图片供应商"} value={providerId} disabled={disabled || !imageProviders.length} onChange={event => set({ providerId: event.target.value })}>{!provider && <option value={providerId}>{providerId ? "供应商已删除" : "暂无图片供应商"}</option>}{imageProviders.map(service => <option key={service.id} value={service.id} disabled={!service.configured}>{service.name}{service.configured ? "" : " · 未配置"}</option>)}</select>
        <select aria-label="图片比例" value={ratio} disabled={disabled} onChange={event => set({ aspect: event.target.value })}>{!imageRatioOptions.includes(ratio) && <option value={ratio}>{ratio}</option>}{imageRatioOptions.map(value => <option key={value} value={value}>{value || "自动"}</option>)}</select>
        <select aria-label="图片质量" value={quality} disabled={disabled} onChange={event => set({ resolution: event.target.value })}>{!validQuality && <option value={quality}>{quality}（不支持）</option>}{imageQualityOptions.map(value => <option key={value} value={value}>{value || "自动"}</option>)}</select>
        <button className="canvas-generation-submit" type="button" disabled={disabled || generating || !(promptDraft.trim() || (item.inputNodeIds ?? []).length) || !onGenerateImage || !provider?.configured || Boolean(settingsError)} title={settingsError || (provider?.configured ? "生成图片" : "请先选择已配置的图片供应商")} onClick={() => void generate()} aria-label="生成图片">↑</button>
      </footer>
      {settingsError && <div role="alert">{settingsError}</div>}
      {generationError && <div role="alert">生成失败：{generationError}</div>}
    </div>}
  </article>;
  if (type === "video-generation") return <article className={`canvas-generation-node canvas-image-generation-node canvas-video-generation-node${selected ? " is-selected" : ""}`} data-generation-id={item.id} data-generation-kind={type}>
    <div className="canvas-generation-heading"><div className="canvas-generation-title nodrag" onDoubleClick={event => { event.stopPropagation(); if (!disabled) { labelCommitStarted.current = false; setEditingLabel(true); } }} title={editingLabel ? undefined : "双击重命名"}>{editingLabel ? <input ref={labelInput} className="canvas-generation-title-input nodrag" aria-label="重命名视频节点" value={labelDraft} maxLength={120} onChange={event => setLabelDraft(event.target.value)} onBlur={finishLabel} onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); finishLabel(); } else if (event.key === "Escape") { event.preventDefault(); cancelLabel(); } }} /> : <><CanvasVideoIcon /><span>{item.label ?? title}</span></>}</div><span className="canvas-generation-heading-actions"><button className="canvas-generation-delete nodrag" type="button" disabled={disabled} aria-label="删除视频生成节点" title="删除节点" onClick={onRemove}>×</button></span></div>
    <div className="canvas-image-generation-preview canvas-video-generation-preview" aria-label={item.generatedVideoPath ? "视频预览" : "视频预览，暂无视频"}>
      {item.generatedVideoPath ? <video ref={videoRef} className="canvas-video-generation-media nodrag nowheel" src={convertFileSrc(item.generatedVideoPath)} controls playsInline preload="metadata" aria-label="生成的视频预览" /> : <><CanvasVideoIcon size={28} />{!videoTask?.running && <span>暂无视频</span>}</>}
      {item.generatedVideoPath && <div className="canvas-video-preview-actions nodrag" onPointerDown={event => event.stopPropagation()}>
        <div className="canvas-video-history-wrap">
          <button type="button" className="canvas-video-preview-action" aria-label="历史生成视频" title="历史生成视频" aria-expanded={videoHistoryOpen} disabled={videoTask?.running} onClick={() => setVideoHistoryOpen(open => !open)}>◷</button>
          {videoHistoryOpen && <div className="canvas-video-history-menu nowheel" role="menu" aria-label="历史生成视频">{history.map((entry, index) => <button type="button" role="menuitem" key={`${entry.path}-${entry.createdAt}-${index}`} className={entry.path === item.generatedVideoPath ? "active" : ""} onClick={() => { onPatch({ generatedVideoPath: entry.path }); setVideoHistoryOpen(false); }}><span className="canvas-video-history-dot" aria-hidden="true" />版本 {history.length - index}{entry.path === item.generatedVideoPath && <small>当前</small>}</button>)}</div>}
        </div>
        <button type="button" className="canvas-video-preview-action" aria-label="截取当前视频画面" title="截取当前视频画面" disabled={disabled || capturingVideoFrame} onClick={() => void captureVideoFrame()}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M4 7h4l2-2h4l2 2h4v12H4z" /><circle cx="12" cy="13" r="3" /></svg></button>
      </div>}
      {videoTask?.running && <span className={item.generatedVideoPath ? "canvas-video-generation-status is-overlay" : "canvas-video-generation-status"} role="status">正在生成视频…</span>}
      {captureError && <span className="canvas-video-capture-error" role="alert">{captureError}</span>}
      <Handle type="target" position={Position.Left} id="image-input" className="canvas-generation-port canvas-generation-port-left canvas-image-input nodrag" aria-label="视频生成输入连接点" isConnectable={!disabled} isConnectableStart={false}>+</Handle><Handle type="source" position={Position.Right} id="image-output" className="canvas-generation-port canvas-generation-port-right nodrag" aria-label="输出连接点" isConnectable={!disabled} isConnectableEnd={false}>+</Handle>
    </div>
    {selected && <div className="canvas-image-generation-editor nodrag" style={{ "--reference-control-scale": Math.min(1, 1 / zoom) } as CSSProperties}>
      <div className="canvas-image-references nowheel"><button type="button" className="canvas-reference-add" disabled={disabled} aria-label="添加参考图" title="添加参考图" onClick={() => setReferencePickerOpen(value => !value)}>+</button>{references.map((asset, index) => <div className="canvas-reference-card" key={asset.id}><button type="button" title={`插入 @图${index + 1} · ${asset.name}`} onClick={() => insertMention(index)}><img src={asset.thumbnailPath || asset.localPath || asset.originalPath ? convertFileSrc(asset.thumbnailPath || asset.localPath || asset.originalPath!) : asset.url} alt={asset.name} /><span>{index + 1}</span></button><button type="button" className="canvas-reference-remove" aria-label={`移除参考图 ${asset.name}`} onClick={() => removeVideoReference(asset.id, false)}>×</button></div>)}{videoNodeImages.map((image, index) => <div className="canvas-reference-card" key={image.id}><button type="button" aria-label={`参考图 ${image.name}`} title={`${image.name} · 来自图片节点`} onClick={() => insertMention(references.length + index)}>{image.path ? <img src={convertFileSrc(image.path)} alt={image.name} /> : <span>待生成</span>}<span>{references.length + index + 1}</span></button><button type="button" className="canvas-reference-remove" disabled={disabled} aria-label={`移除参考图 ${image.name}`} onClick={() => removeVideoReference(image.id, true)}>×</button></div>)}</div>
      {referencePickerOpen && <div className="canvas-reference-picker nowheel" role="dialog" aria-label="选择参考图">{assets.filter(asset => asset.kind === "image").map(asset => <button type="button" key={asset.id} disabled={(item.referenceIds ?? []).includes(asset.id)} onClick={() => { set({ referenceIds: [...(item.referenceIds ?? []), asset.id] }); setReferencePickerOpen(false); }}><img src={asset.thumbnailPath || asset.localPath || asset.originalPath ? convertFileSrc(asset.thumbnailPath || asset.localPath || asset.originalPath!) : asset.url} alt="" /><span>{asset.name}</span></button>)}{!assets.some(asset => asset.kind === "image") && <span>暂无图片素材</span>}</div>}
      {mentionQuery !== null && references.length > 0 && <div className="canvas-reference-mentions nowheel">{references.map((asset, index) => ({ asset, index })).filter(({ asset, index }) => `图${index + 1}`.includes(mentionQuery) || asset.name.includes(mentionQuery)).map(({ asset, index }) => <button type="button" key={asset.id} onMouseDown={event => event.preventDefault()} onClick={() => insertMention(index)}>@图{index + 1} · {asset.name}</button>)}</div>}
      <textarea ref={promptInput} className="canvas-generation-prompt nowheel" aria-label="视频生成提示词" placeholder="描述你想生成的视频" value={promptDraft} disabled={disabled} onChange={event => { const input = event.currentTarget; const before = input.value.slice(0, input.selectionStart); const at = before.lastIndexOf("@"); if (at >= 0 && !/\s/.test(before.slice(at + 1))) { mentionRange.current = { start: at, end: input.selectionStart }; setMentionQuery(before.slice(at + 1)); } else setMentionQuery(null); setPromptDraft(input.value); set({ prompt: input.value }); }} onKeyDown={event => { if (event.key === "Escape") setMentionQuery(null); }} />
      <footer className="canvas-generation-controls canvas-video-generation-actions">
        <CanvasPromptPickerButton library={promptLibrary} input={promptInput} value={promptDraft} target="视频提示词" disabled={disabled || generating} onInsert={value => { setPromptDraft(value); set({ prompt: value }); }} />
        <div className="canvas-video-provider-picker"><button type="button" className="canvas-video-action-button" aria-label="选择视频 API 供应商" aria-expanded={videoProviderOpen} disabled={disabled || !videoProviders.length} onClick={() => { setVideoProviderOpen(open => !open); setVideoSettingsOpen(false); }}><span className="canvas-video-provider-name">{videoProvider?.name ?? "选择供应商"}</span><span aria-hidden="true">⌄</span></button>
          {videoProviderOpen && <div className="canvas-video-provider-menu nowheel" role="menu" aria-label="视频 API 供应商">{videoProviders.map(service => <button type="button" role="menuitemradio" aria-checked={service.id === videoProviderId} key={service.id} className={service.id === videoProviderId ? "active" : ""} onClick={() => { set({ providerId: service.id, model: service.model }); setVideoProviderOpen(false); }}><span>{service.name}</span>{service.id === videoProviderId && <small>当前</small>}</button>)}{!videoProviders.length && <span>暂无已配置的视频 API</span>}</div>}
        </div>
        <button type="button" className="canvas-video-action-button" aria-haspopup="dialog" aria-expanded={videoSettingsOpen} disabled={disabled || !videoProvider} onClick={() => { setVideoSettingsOpen(open => !open); setVideoProviderOpen(false); }}>视频设置 <span aria-hidden="true">⌄</span></button>
        <button className="canvas-generation-submit" type="button" disabled={disabled || videoTask?.running || !(promptDraft.trim() || (item.inputNodeIds ?? []).length) || !videoProvider} title={videoTask?.running ? "正在生成视频" : "生成视频"} aria-label="生成视频" onClick={() => { try { setGenerationError(""); onGenerateVideo({ ...item, prompt: resolveCanvasNodePrompt(canvas, item, promptDraft, true), providerId: videoProviderId, gradioRatio: gradioSettings.ratio, gradioSizeIndex: gradioSettings.sizeIndex, gradioSteps: gradioSettings.steps, gradioEngine: gradioSettings.engine, gradioLowresScale: gradioSettings.lowresScale, gradioTransitionStep: gradioSettings.transitionStep }); } catch (error) { setGenerationError(String(error)); } }}>↑</button>
      </footer>
      {(generationError || videoTask?.error) && <span role="alert">{generationError || videoTask?.error}</span>}
      {videoSettingsOpen && videoProvider && <div className="ai-duration-popover canvas-video-settings-popover nowheel" role="dialog" aria-label="视频生成设置"><VideoGenerationSettingsPanel service={videoProvider} ratio={item.aspect ?? ""} resolution={videoResolution} duration={(item.duration ?? "").replace(/s$/i, "")} durationSpecified={item.durationSpecified ?? Boolean(item.duration)} gradioSettings={gradioSettings} storyboard onRatio={value => set({ aspect: value })} onResolution={value => set({ resolution: value.toUpperCase() })} onDuration={value => set({ duration: value ? `${value}s` : "" })} onDurationSpecified={value => set({ durationSpecified: value })} onGradioChange={value => set({ gradioRatio: value.ratio, gradioSizeIndex: value.sizeIndex, gradioSteps: value.steps, gradioEngine: value.engine, gradioLowresScale: value.lowresScale, gradioTransitionStep: value.transitionStep })} /></div>}
    </div>}
  </article>;
  return <article className={`canvas-generation-node canvas-image-generation-node canvas-audio-generation-node${selected ? " is-selected" : ""}`} data-generation-id={item.id} data-generation-kind={type}>
    <div className="canvas-generation-heading"><div className="canvas-generation-title nodrag" onDoubleClick={event => { event.stopPropagation(); if (!disabled) { labelCommitStarted.current = false; setEditingLabel(true); } }} title={editingLabel ? undefined : "双击重命名"}>{editingLabel ? <input ref={labelInput} className="canvas-generation-title-input nodrag" aria-label="重命名音频节点" value={labelDraft} maxLength={120} onChange={event => setLabelDraft(event.target.value)} onBlur={finishLabel} onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); finishLabel(); } else if (event.key === "Escape") { event.preventDefault(); cancelLabel(); } }} /> : <><CanvasAudioIcon /><span>{item.label ?? title}</span></>}</div><span className="canvas-generation-heading-actions"><button className="canvas-generation-delete nodrag" type="button" disabled={disabled} aria-label="删除音频生成节点" title="删除节点" onClick={onRemove}>×</button></span></div>
    <div className="canvas-image-generation-preview canvas-audio-generation-preview" aria-label={item.generatedAudioPath ? "音频预览" : "音频预览，暂无音频"}>
      {item.generatedAudioPath ? <div className="canvas-audio-generation-media"><CanvasAudioIcon size={28} /><audio className="canvas-audio-generation-player nodrag nowheel" src={convertFileSrc(item.generatedAudioPath)} controls preload="metadata" aria-label="生成的音频预览">你的系统暂不支持播放此音频。</audio></div> : <><CanvasAudioIcon size={28} /><span>暂无音频</span></>}
      <Handle type="target" position={Position.Left} id="image-input" className="canvas-generation-port canvas-generation-port-left canvas-image-input nodrag" aria-label="音频生成输入连接点" isConnectable={!disabled} isConnectableStart={false}>+</Handle><Handle type="source" position={Position.Right} id="image-output" className="canvas-generation-port canvas-generation-port-right nodrag" aria-label="输出连接点" isConnectable={!disabled} isConnectableEnd={false}>+</Handle>
    </div>
    {selected && <div className="canvas-image-generation-editor canvas-audio-generation-editor nodrag">
      <textarea ref={promptInput} className="canvas-generation-prompt nowheel" aria-label={promptLabel} onFocus={() => setAudioPromptTarget("prompt")} placeholder={placeholder} value={promptDraft} disabled={disabled} onChange={event => { setPromptDraft(event.target.value); set({ prompt: event.target.value }); }} />
      {isLocalMusic && musicMode !== "instrumental" && <textarea ref={lyricsInput} onFocus={() => setAudioPromptTarget("lyrics")} className="canvas-generation-prompt nowheel" aria-label="歌曲歌词" placeholder="填写歌词，也可连接上游文本节点" value={item.musicLyrics ?? ""} disabled={disabled || generating} onChange={event => set({ musicLyrics: event.target.value })} />}
      {isLocalMusic && musicMode === "cover" && <small>请连接一个音频素材或音频生成节点作为翻唱原音频。</small>}
      <footer className="canvas-generation-controls">
        <CanvasPromptPickerButton library={promptLibrary} input={isLocalMusic && musicMode !== "instrumental" && audioPromptTarget === "lyrics" ? lyricsInput : promptInput} value={isLocalMusic && musicMode !== "instrumental" && audioPromptTarget === "lyrics" ? item.musicLyrics ?? "" : promptDraft} target={isLocalMusic && musicMode !== "instrumental" && audioPromptTarget === "lyrics" ? "歌词" : "音频描述"} disabled={disabled || generating} onInsert={value => { if (isLocalMusic && musicMode !== "instrumental" && audioPromptTarget === "lyrics") set({ musicLyrics: value }); else { setPromptDraft(value); set({ prompt: value }); } }} />
        <div className="canvas-video-provider-picker canvas-audio-provider-picker">
          <button type="button" className="canvas-video-action-button" aria-label={`音频 API，${audioProvider?.name ?? "选择供应商"}`} aria-haspopup="listbox" aria-expanded={audioProviderOpen} disabled={disabled || !audioProviders.length} onClick={() => { setAudioProviderOpen(open => !open); setAudioSettingsOpen(false); }}><span className="canvas-audio-provider-name">{audioProvider?.name ?? "选择音频 API"}</span><span aria-hidden="true">⌄</span></button>
          {audioProviderOpen && <div className="canvas-video-provider-menu" role="listbox" aria-label="音频 API 供应商">{audioProviders.map(service => <button key={service.id} type="button" role="option" aria-selected={service.id === audioProviderId} className={service.id === audioProviderId ? "active" : ""} onClick={() => { set({ providerId: service.id, model: service.model ?? item.model }); setAudioProviderOpen(false); }}><span>{service.name}</span>{service.id === audioProviderId && <small>当前</small>}</button>)}</div>}
        </div>
        <button type="button" className="canvas-audio-settings-button" aria-label="音频设置" title="音频设置" aria-haspopup="dialog" aria-expanded={audioSettingsOpen} disabled={disabled || !audioProvider || (audioProvider.audioApiFormat !== "volc-audio" && !isLocalMusic)} onClick={() => { setAudioSettingsOpen(open => !open); setAudioProviderOpen(false); }}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3" /><path d="m19.4 15 .1.1 1.4 1.1-1.4 2.4-1.7-.7a8 8 0 0 1-1.7 1l-.3 1.8h-2.8l-.3-1.8a8 8 0 0 1-1.7-1l-1.7.7-1.4-2.4L7.3 15a8 8 0 0 1 0-2l-.1-.1-1.4-1.1 1.4-2.4 1.7.7a8 8 0 0 1 1.7-1l.3-1.8h2.8l.3 1.8a8 8 0 0 1 1.7 1l1.7-.7 1.4 2.4-1.4 1.1a8 8 0 0 1 0 2Z" /></svg></button>
        <button className="canvas-generation-submit" type="button" disabled={disabled || generating || !(promptDraft.trim() || (item.inputNodeIds ?? []).length) || !audioProvider} title={generating ? "正在生成音频" : "生成音频"} aria-label="生成音频" onClick={() => void generateAudio()}>↑</button>
      </footer>
      {generating && <div role="status">正在生成音频…</div>}
      {generationError && <div role="alert">生成失败：{generationError}</div>}
      {audioSettingsOpen && isLocalMusic && <div className="canvas-video-settings-popover canvas-audio-settings-popover ai-music-settings-popover nowheel" style={{ position: "absolute" }} role="dialog" aria-label="音乐生成设置"><MusicSettingsPanel idPrefix={`canvas-music-${item.id}`} mode={musicMode} value={musicParameters} disabled={disabled || generating} onModeChange={mode => { if (mode !== "audio") set({ musicMode: mode }); }} onChange={value => set({ musicDuration: value.duration, musicSeed: value.seed, musicSteps: value.steps, musicTokens: value.tokens, musicDurationMode: value.durationMode, musicTokensMode: value.tokensMode })} /></div>}
      {audioSettingsOpen && audioProvider?.audioApiFormat === "volc-audio" && <div className="canvas-video-settings-popover canvas-audio-settings-popover nowheel" role="dialog" aria-label="音频生成设置"><header><strong>{audioProvider.name} · 音频设置</strong><span>{audioProvider.model ?? "默认模型"}</span></header><div className="canvas-audio-settings-grid">
        <label><span>输出格式</span><select aria-label="音频输出格式" disabled={disabled} value={item.audioFormat ?? "mp3"} onChange={event => { const format = event.target.value as NonNullable<ReferenceCanvasItem["audioFormat"]>; set({ audioFormat: format, audioSampleRate: format === "ogg_opus" ? 48000 : format === "wav" ? 40000 : 44100 }); }}><option value="mp3">MP3</option><option value="wav">WAV</option><option value="ogg_opus">Ogg Opus</option></select></label>
        <label><span>采样率（Hz）</span><select aria-label="音频采样率" disabled={disabled} value={item.audioSampleRate ?? 44100} onChange={event => set({ audioSampleRate: Number(event.target.value) })}>{(item.audioFormat === "ogg_opus" ? [48000] : item.audioFormat === "wav" ? [8000, 16000, 24000, 32000, 40000, 44100, 48000] : [8000, 16000, 24000, 32000, 44100, 48000]).map(rate => <option key={rate} value={rate}>{rate}</option>)}</select></label>
        <label><span>语速 <small>0 为原速</small></span><input aria-label="音频语速" type="number" min={-50} max={100} value={item.audioSpeechRate ?? 0} disabled={disabled} onChange={event => set({ audioSpeechRate: Math.max(-50, Math.min(100, Number(event.target.value) || 0)) })} /></label>
        <label><span>音量 <small>0 为原音量</small></span><input aria-label="音频音量" type="number" min={-50} max={100} value={item.audioLoudnessRate ?? 0} disabled={disabled} onChange={event => set({ audioLoudnessRate: Math.max(-50, Math.min(100, Number(event.target.value) || 0)) })} /></label>
        <label><span>音调 <small>0 为原音调</small></span><input aria-label="音频音调" type="number" min={-12} max={12} value={item.audioPitchRate ?? 0} disabled={disabled} onChange={event => set({ audioPitchRate: Math.max(-12, Math.min(12, Number(event.target.value) || 0)) })} /></label>
        <label><span>音色 ID（可选）</span><input aria-label="音频音色 ID" value={item.audioSpeaker ?? ""} disabled={disabled} placeholder="输入音色 ID" onChange={event => set({ audioSpeaker: event.target.value })} /></label>
      </div></div>}
    </div>}
  </article>;
}

type TextReference = { name: string; kind: "image" | "video" | "audio"; path: string };

function TextCanvasNode({ promptLibrary, item, canvas, assets, selected, disabled, agentProviders, activeAgentProviderId, videoPosters, onPatch, onGenerate, onRemove, onAddReference, onPreview }: { promptLibrary: CustomPromptLibrary; item: ReferenceCanvasItem; canvas: ReferenceCanvas2d; assets: StoryboardReferenceMedia[]; selected: boolean; disabled: boolean; agentProviders: ReferenceImageProvider[]; activeAgentProviderId: string; videoPosters: Record<string, string>; onPatch: (patch: Partial<ReferenceCanvasItem>) => void; onGenerate: (providerId: string, prompt: string, references: TextReference[]) => Promise<string>; onRemove: () => void; onAddReference: (id: string) => void; onPreview: (id: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [copyStatus, setCopyStatus] = useState("");
  const expandButton = useRef<HTMLButtonElement>(null);
  const expandedCloseButton = useRef<HTMLButtonElement>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [previewId, setPreviewId] = useState<string>();
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [error, setError] = useState("");
  const editor = useRef<HTMLTextAreaElement>(null);
  const [textDraft, setTextDraft] = useState(item.text ?? "");
  const promptInput = useRef<HTMLTextAreaElement>(null);
  const [editingLabel, setEditingLabel] = useState(false);
  const [labelDraft, setLabelDraft] = useState(item.label ?? "文本");
  const labelInput = useRef<HTMLInputElement>(null);
  const labelCommitStarted = useRef(false);
  const [promptDraft, setPromptDraft] = useState(item.prompt ?? "");
  useEffect(() => { if (document.activeElement !== editor.current) setTextDraft(item.text ?? ""); }, [item.text]);
  useEffect(() => { if (document.activeElement !== promptInput.current) setPromptDraft(item.prompt ?? ""); }, [item.prompt]);
  useEffect(() => { if (editing) { const timer = setTimeout(() => editor.current?.focus(), 0); return () => clearTimeout(timer); } }, [editing]);
  useEffect(() => { if (!editingLabel) setLabelDraft(item.label ?? "文本"); }, [editingLabel, item.label]);
  useEffect(() => { if (editingLabel) { const timer = setTimeout(() => { labelInput.current?.focus(); labelInput.current?.select(); }, 0); return () => clearTimeout(timer); } }, [editingLabel]);
  useEffect(() => {
    if (!expanded) return;
    const timer = setTimeout(() => expandedCloseButton.current?.focus(), 0);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setExpanded(false); }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => { clearTimeout(timer); window.removeEventListener("keydown", onKeyDown, true); expandButton.current?.focus(); };
  }, [expanded]);
  function finishLabel() {
    if (labelCommitStarted.current) return;
    labelCommitStarted.current = true;
    const next = labelDraft.trim();
    setEditingLabel(false);
    if (!disabled && next && next !== (item.label ?? "文本")) onPatch({ label: next });
    else setLabelDraft(item.label ?? "文本");
  }
  function cancelLabel() {
    labelCommitStarted.current = true;
    setLabelDraft(item.label ?? "文本");
    setEditingLabel(false);
  }
  function finishTextEditing() {
    if (textDraft !== (item.text ?? "")) onPatch({ text: textDraft });
    setEditing(false);
  }
  const providerId = item.providerId ?? activeAgentProviderId;
  const provider = agentProviders.find(service => service.id === providerId);
  const sources = (item.inputNodeIds ?? []).map(id => ({ id, node: canvas.items.find(entry => entry.id === id), asset: assets.find(asset => asset.id === (canvas.items.find(entry => entry.id === id)?.assetId ?? id)) }));
  const sourceInfo = (source: typeof sources[number]) => {
    const kind = source.asset?.kind ?? (source.node?.type === "image-generation" ? "image" : source.node?.type === "video-generation" ? "video" : source.node?.type === "audio-generation" ? "audio" : "text");
    const path = source.asset?.localPath || source.asset?.originalPath || source.asset?.url || (kind === "image" ? source.node?.generatedImagePath : kind === "video" ? source.node?.generatedVideoPath : kind === "audio" ? source.node?.generatedAudioPath : undefined);
    const poster = source.asset?.thumbnailPath || (path ? videoPosters[path] : undefined);
    return { kind, path, poster, name: source.asset?.name ?? source.node?.label ?? "参考已删除" };
  };
  const preview = sources.find(source => source.id === previewId);
  const generate = async () => {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError("");
    try {
      const references: TextReference[] = [];
      const texts: string[] = [];
      for (const source of sources) {
        if (!source.node) throw new Error("上游节点已不存在，请移除对应连线。");
        if (source.node.type === "text") { if (!source.node.text?.trim()) throw new Error(`上游${source.node.label ?? "文本节点"}为空。`); texts.push(source.node.text.trim()); continue; }
        if (source.node.type) {
          const kind = source.node.type === "image-generation" ? "image" : source.node.type === "video-generation" ? "video" : "audio";
          const path = kind === "image" ? source.node.generatedImagePath : kind === "video" ? source.node.generatedVideoPath : source.node.generatedAudioPath;
          if (!path) throw new Error(`上游${source.node.label ?? "生成节点"}尚未生成结果。`);
          references.push({ name: source.node.label ?? kind, kind, path });
        } else {
          if (!source.asset) throw new Error("参考素材已不存在或已删除，请移除对应连线。");
          const path = source.asset.originalPath || source.asset.localPath;
          if (!path) throw new Error(`参考素材“${source.asset.name}”没有可用的本地文件。`);
          references.push({ name: source.asset.name, kind: source.asset.kind, path });
        }
      }
      const prompt = [...texts, promptDraft.trim()].filter(Boolean).join("\n\n");
      if (!prompt) throw new Error("请输入生成提示词或连接非空文本节点。");
      const text = await onGenerate(providerId, prompt, references);
      onPatch({ text });
    } catch (err) { setError(String(err)); } finally { lock.current = false; setBusy(false); }
  };
  return <article className={`canvas-generation-node canvas-image-generation-node canvas-text-node-new${selected ? " is-selected" : ""}`} data-text-node-id={item.id}>
    <div className="canvas-generation-heading"><div className="canvas-generation-title nodrag" title={editingLabel ? undefined : "双击重命名"} onDoubleClick={event => { event.stopPropagation(); if (!disabled && !busy) { labelCommitStarted.current = false; setEditingLabel(true); } }}>{editingLabel ? <input ref={labelInput} className="canvas-generation-title-input nodrag" aria-label="重命名文本节点" value={labelDraft} maxLength={120} onChange={event => setLabelDraft(event.target.value)} onBlur={finishLabel} onKeyDown={event => { if (event.nativeEvent.isComposing) return; if (event.key === "Enter") { event.preventDefault(); finishLabel(); } else if (event.key === "Escape") { event.preventDefault(); cancelLabel(); } }} /> : <><button ref={expandButton} className="canvas-text-expand nodrag" type="button" aria-label="放大预览文本" title="放大预览" onDoubleClick={event => event.stopPropagation()} onClick={() => { setCopyStatus(""); setExpanded(true); }}><CanvasExpandIcon /><span className="canvas-text-icon" aria-hidden="true">T</span></button><span>{item.label ?? "文本"}</span></>}</div><span className="canvas-generation-heading-actions"><button className="canvas-generation-delete nodrag" type="button" disabled={disabled || busy} aria-label="删除文本节点" title="删除节点" onClick={onRemove}>×</button></span></div>
    <div className="canvas-image-generation-preview canvas-text-preview" aria-label={item.text ? "文本预览" : "文本预览，暂无文本"} onDoubleClick={event => { event.stopPropagation(); if (!disabled && !busy) setEditing(true); }}>
      {editing ? <textarea ref={editor} className="canvas-text-preview-content canvas-text-inline-edit nodrag nowheel" aria-label="编辑文本" value={textDraft} onChange={event => setTextDraft(event.target.value)} onBlur={finishTextEditing} onKeyDown={event => { if (event.key === "Escape") event.currentTarget.blur(); }} /> : item.text ? <div className="canvas-text-preview-content nowheel" onMouseDown={event => { const element = event.currentTarget; if (event.clientX >= element.getBoundingClientRect().left + element.clientLeft + element.clientWidth) event.stopPropagation(); }}>{item.text}</div> : <><span className="canvas-image-generation-empty" aria-hidden="true">T</span><span>暂无文本</span></>}
      <Handle type="target" position={Position.Left} id="image-input" className="canvas-generation-port canvas-generation-port-left nodrag" aria-label="文本参考输入连接点" isConnectable={!disabled} isConnectableStart={false}>+</Handle><Handle type="source" position={Position.Right} id="image-output" className="canvas-generation-port canvas-generation-port-right nodrag" aria-label="输出连接点" isConnectable={!disabled} isConnectableEnd={false}>+</Handle>
    </div>
    {selected && <div className="canvas-image-generation-editor canvas-text-editor nodrag">
      <div className="canvas-image-references canvas-text-reference-list nowheel" aria-label="已连接参考"><button type="button" className="canvas-reference-add" disabled={disabled || busy} aria-label="添加参考素材" title="添加参考素材" aria-expanded={pickerOpen} onClick={() => setPickerOpen(open => !open)}>+</button>{sources.map(source => { const info = sourceInfo(source); return <div className="canvas-reference-card canvas-text-reference-card" key={source.id}><button type="button" aria-label={`预览参考 ${info.name}`} title={info.name} onClick={() => source.asset ? onPreview(source.asset.id) : setPreviewId(source.id)}>{info.kind === "image" && info.path ? <img src={convertFileSrc(info.path)} alt="" /> : info.kind === "video" && info.poster ? <img src={convertFileSrc(info.poster)} alt="" /> : info.kind === "video" && info.path ? <video src={convertFileSrc(info.path)} preload="metadata" muted /> : info.kind === "audio" ? <CanvasAudioIcon size={15} /> : info.kind === "video" ? <CanvasVideoIcon size={15} /> : info.kind === "image" ? <CanvasImageIcon size={15} /> : <b>T</b>}{info.kind === "video" && <span className="canvas-text-reference-kind">视频</span>}</button><button type="button" className="canvas-reference-remove" disabled={disabled || busy} aria-label={`移除参考 ${info.name}`} title={`移除参考 ${info.name}`} onClick={() => onPatch({ inputNodeIds: (item.inputNodeIds ?? []).filter(id => id !== source.id) })}>×</button></div>; })}</div>
      {pickerOpen && <div className="canvas-reference-picker nowheel" role="dialog" aria-label="选择参考素材">{assets.map(asset => <button type="button" key={asset.id} disabled={disabled || busy || (item.inputNodeIds ?? []).includes(asset.id)} onClick={() => { onAddReference(asset.id); setPickerOpen(false); }}>{asset.kind === "image" && (asset.thumbnailPath || asset.localPath || asset.originalPath || asset.url) ? <img src={convertFileSrc(asset.thumbnailPath || asset.localPath || asset.originalPath || asset.url)} alt="" /> : asset.kind === "video" ? <CanvasVideoIcon size={20} /> : <CanvasAudioIcon size={20} />}<span>{asset.name}</span></button>)}{!assets.length && <span>当前项目暂无素材</span>}</div>}
      {preview && (() => { const info = sourceInfo(preview); return <div className="canvas-text-reference-preview nowheel" role="dialog" aria-label={`参考预览 ${info.name}`}><header><strong>{info.name}</strong><button type="button" aria-label="关闭参考预览" onClick={() => setPreviewId(undefined)}>×</button></header>{info.kind === "image" && info.path ? <img src={convertFileSrc(info.path)} alt={info.name} /> : info.kind === "video" && info.path ? <video src={convertFileSrc(info.path)} controls playsInline /> : info.kind === "audio" && info.path ? <audio src={convertFileSrc(info.path)} controls /> : info.kind === "text" ? <p>{preview.node?.text || "暂无文本"}</p> : <p>暂无生成结果</p>}</div>; })()}
      <textarea ref={promptInput} className="canvas-generation-prompt nowheel" aria-label="文本生成提示词" placeholder="描述你想生成的文本" value={promptDraft} disabled={disabled || busy} onChange={event => setPromptDraft(event.target.value)} onBlur={() => { if (promptDraft !== (item.prompt ?? "")) onPatch({ prompt: promptDraft }); }} />
      <footer className="canvas-generation-controls"><CanvasPromptPickerButton library={promptLibrary} input={promptInput} value={promptDraft} target="文本提示词" disabled={disabled || busy} onInsert={value => { setPromptDraft(value); onPatch({ prompt: value }); }} /><select className="canvas-text-agent" aria-label="文本 Agent 供应商" value={providerId} disabled={disabled || busy || !agentProviders.length} title={provider ? `${provider.name} · ${provider.model ?? ""}` : "请选择 Agent 供应商"} onChange={event => onPatch({ providerId: event.target.value })}>{!provider && <option value={providerId}>{providerId ? "供应商已删除" : "暂无 Agent 供应商"}</option>}{agentProviders.map(service => <option key={service.id} value={service.id} disabled={!service.configured}>{service.name}{service.configured ? "" : " · 未配置"}</option>)}</select><button className="canvas-generation-submit" type="button" aria-label="生成文本" disabled={disabled || busy || !provider?.configured || !(promptDraft.trim() || sources.length)} onClick={() => void generate()}>{busy ? "…" : "↑"}</button></footer>
      {error && <div role="alert">生成失败：{error}</div>}
    </div>}
    {expanded && createPortal(<div className="canvas-text-expanded-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) setExpanded(false); }}>
      <section className="canvas-text-expanded-dialog" role="dialog" aria-modal="true" aria-labelledby={`canvas-text-expanded-title-${item.id}`}>
        <header><div><strong id={`canvas-text-expanded-title-${item.id}`}>{item.label ?? "文本"}</strong><span>{(item.text ?? "").length.toLocaleString()} 字符</span></div><button ref={expandedCloseButton} type="button" aria-label="关闭文本预览" title="关闭" onClick={() => setExpanded(false)}><CanvasCloseIcon /></button></header>
        <pre className="canvas-text-expanded-content">{item.text || "暂无文本"}</pre>
        <footer><span role="status">{copyStatus || "只读预览"}</span><button type="button" onClick={async () => { try { await navigator.clipboard.writeText(item.text ?? ""); setCopyStatus("已复制"); } catch { setCopyStatus("复制失败，请选择正文后手动复制"); } }}>复制文本</button></footer>
      </section>
    </div>, document.body)}
  </article>;
}

export function InfiniteCanvas<T extends StoryboardReferenceMedia>(props: {
  promptLibrary: CustomPromptLibrary; projectId: string; active: boolean; initial?: ReferenceCanvas2d; apiRef: RefObject<ReferenceCanvasHandle>;
  collapsed: boolean;
  assets: T[]; locked: boolean; saving: boolean;
  thumbnail: (asset: T) => ReactNode; videoPosters: Record<string, string>;
  onPreview: (asset: T, onSaved?: (assetId: string) => void) => void; onChange: (canvas: ReferenceCanvas2d) => void;
  onEmptyContextMenu: (x: number, y: number) => void;
  onNodeContextMenu: (nodeId: string, assetIds: string[], x: number, y: number) => void;
  imageProviders: ReferenceImageProvider[]; activeImageProviderId: string;
  videoProviders: VideoSettingsProvider[]; activeVideoProviderId: string;
  gradioVideoDefaults: ReturnType<typeof normalizeGradioVideoSettings>;
  audioProviders: ReferenceAudioProvider[]; activeAudioProviderId: string;
  onGenerateImage: (prompt: string, providerId: string, settings: ImageGenerationParameters, referenceIds: string[]) => Promise<string>;
  onGenerateVideo: (item: ReferenceCanvasItem, images: CanvasVideoImageInput[]) => Promise<string>;
  onGenerateAudio: (item: ReferenceCanvasItem) => Promise<string>;
  agentProviders: ReferenceImageProvider[]; activeAgentProviderId: string; onGenerateText: (providerId: string, prompt: string, references: TextReference[]) => Promise<string>;
  onCaptureVideo: (path: string, time: number) => Promise<string>;
  imageDefaults: ImageGenerationParameters; imageSettingsError: (providerId: string, settings: ImageGenerationParameters) => string | null;
}) {
  const [canvas, setCanvas] = useState<ReferenceCanvas2d>(() => props.initial ?? { items: [], view: { x: 0, y: 0, zoom: defaultZoom }, hiddenIds: [] });
  const [draftReady, setDraftReady] = useState(false);
  const [draftError, setDraftError] = useState(false);
  const [, setVideoTaskVersion] = useState(0);
  const [history, setHistory] = useState<ReferenceCanvas2d[]>([]);
  const historyRef = useRef<ReferenceCanvas2d[]>([]);
  const [future, setFuture] = useState<ReferenceCanvas2d[]>([]);
  const futureRef = useRef<ReferenceCanvas2d[]>([]);
  const editGroup = useRef<EventTarget | null>(null);
  const current = useRef(canvas);
  const latest = useRef(props);
  latest.current = props;
  const viewport = useRef<HTMLDivElement>(null);
  const mergeTimer = useRef<ReturnType<typeof setTimeout>>();
  const pendingCommit = useRef<ReferenceCanvas2d | null>(null);
  const ready = useRef(false);
  const draftAvailable = useRef(true);
  const mounted = useRef(true);
  const draftKey = referenceCanvasDraftKey(props.projectId, "", "");
  const assets = useMemo(() => new Map(props.assets.map(asset => [asset.id, asset])), [props.assets]);
  const visible = canvas.items.filter(item => assets.has(item.assetId ?? item.id));

  function flushCommit() {
    clearTimeout(mergeTimer.current);
    const pending = pendingCommit.current;
    pendingCommit.current = null;
    if (pending) latest.current.onChange(pending);
  }
  function persist(next: ReferenceCanvas2d) {
    const stamped = { ...next, updatedAt: Math.max(Date.now(), (current.current.updatedAt ?? 0) + 1) };
    current.current = stamped;
    pendingCommit.current = stamped;
    if (!draftAvailable.current) { flushCommit(); return; }
    clearTimeout(mergeTimer.current);
    mergeTimer.current = setTimeout(flushCommit, 5000);
    void writeReferenceCanvasDraft(draftKey, stamped).catch(() => {
      if (mounted.current) { draftAvailable.current = false; setDraftError(true); flushCommit(); }
    });
  }
  function update(next: ReferenceCanvas2d, remember = true) {
    if (!ready.current || next === current.current) return;
    const changed = JSON.stringify([next.items, next.hiddenIds ?? []]) !== JSON.stringify([current.current.items, current.current.hiddenIds ?? []]);
    if (remember && changed) {
      const focused = document.activeElement;
      const editing = focused instanceof HTMLElement && focused.matches("input:not([type=checkbox]):not([type=radio]), textarea, [contenteditable=true]") ? focused : null;
      if (!editing || editGroup.current !== editing) {
        historyRef.current = [...historyRef.current.slice(-39), current.current];
        setHistory(historyRef.current);
      }
      editGroup.current = editing;
      futureRef.current = [];
      setFuture([]);
    }
    setCanvas(next);
    persist(next);
  }
  function generateVideo(item: ReferenceCanvasItem) {
    const key = videoTaskKey(props.projectId, item.id);
    if (videoTasks.get(key)?.running) return;
    videoTasks.set(key, { running: true });
    window.dispatchEvent(new Event(videoTaskEvent));
    const snapshot = current.current;
    void (async () => {
      try {
        await writeReferenceCanvasDraft(draftKey, snapshot);
        const path = await props.onGenerateVideo(item, canvasVideoImageInputs(snapshot, item));
        const createdAt = Date.now();
        await patchReferenceCanvasDraftVideo(draftKey, item.id, path, createdAt);
        videoTasks.set(key, { running: false, path });
        if (!activeVideoCanvases.get(draftKey)) {
          const draft = await readReferenceCanvasDraft(draftKey);
          if (!activeVideoCanvases.get(draftKey) && draft?.items.some(entry => entry.id === item.id && entry.generatedVideoPath === path)) latest.current.onChange(draft);
        }
      } catch (error) {
        videoTasks.set(key, { running: false, error: String(error) });
      }
      window.dispatchEvent(new Event(videoTaskEvent));
    })();
  }
  useEffect(() => {
    const refresh = () => {
      setVideoTaskVersion(version => version + 1);
      if (!ready.current) return;
      const paths = new Map(current.current.items.flatMap(item => {
        const task = videoTasks.get(videoTaskKey(props.projectId, item.id));
        return task?.path ? [[item.id, task.path] as const] : [];
      }));
      if (!paths.size) return;
      for (const id of paths.keys()) videoTasks.delete(videoTaskKey(props.projectId, id));
      update({ ...current.current, items: current.current.items.map(item => paths.has(item.id) ? addGeneratedVideo(item, paths.get(item.id)!, Date.now()) : item) }, false);
      flushCommit();
    };
    activeVideoCanvases.set(draftKey, (activeVideoCanvases.get(draftKey) ?? 0) + 1);
    window.addEventListener(videoTaskEvent, refresh);
    if (draftReady) refresh();
    return () => {
      window.removeEventListener(videoTaskEvent, refresh);
      const remaining = (activeVideoCanvases.get(draftKey) ?? 1) - 1;
      if (remaining) activeVideoCanvases.set(draftKey, remaining);
      else activeVideoCanvases.delete(draftKey);
    };
  }, [draftReady, props.projectId, draftKey]);
  function addAsset(id: string, point?: CanvasPoint, imported = false) {
    const base = current.current;
    if ((!imported && !latest.current.assets.some(asset => asset.id === id)) || base.items.some(item => item.id === id) || !ready.current || latest.current.locked || latest.current.saving) return;
    update({ ...base, hiddenIds: (base.hiddenIds ?? []).filter(value => value !== id), items: [...base.items, { id, x: point?.x ?? 90 + (base.items.length % 4) * 250, y: point?.y ?? 80 + Math.floor(base.items.length / 4) * 190 }] });
  }
  function addNode(type: ReferenceCanvasGenerationType | "text", point: CanvasPoint) {
    const base = current.current;
    if (!ready.current || latest.current.locked || latest.current.saving) return;
    if (type === "text") {
      const numbers = base.items.filter(item => item.type === "text").map(item => Number(item.label?.match(/^文本 (\d+)$/)?.[1] ?? 0));
      update({ ...base, items: [...base.items, { id: `text-${crypto.randomUUID()}`, type, text: "", providerId: latest.current.activeAgentProviderId || undefined, label: `文本 ${Math.max(0, ...numbers) + 1}`, ...point }] });
      return;
    }
    const count = base.items.filter(item => item.type === type).length;
    update({ ...base, items: [...base.items, { ...generationDefaults[type], ...(type === "image-generation" ? { aspect: latest.current.imageDefaults.ratio, resolution: latest.current.imageDefaults.imageSize } : type === "audio-generation" ? { providerId: latest.current.activeAudioProviderId, model: latest.current.audioProviders.find(provider => provider.id === latest.current.activeAudioProviderId)?.model ?? generationDefaults[type].model } : {}), id: `${type}-${crypto.randomUUID()}`, type, label: `${generationTitle(type)} ${count + 1}`, ...point }] });
  }
  useImperativeHandle(props.apiRef, () => ({ addAsset, addNode, toCanvasPoint: (x, y) => {
    const rect = viewport.current?.getBoundingClientRect(), view = current.current.view;
    return rect ? { x: (x - rect.left - view.x) / view.zoom, y: (y - rect.top - view.y) / view.zoom } : undefined;
  } }));
  function remove(id: string) {
    const base = current.current;
    update({ ...base, hiddenIds: base.items.find(item => item.id === id)?.assetId ? base.hiddenIds : [...new Set([...(base.hiddenIds ?? []), id])], items: base.items.filter(item => item.id !== id).map(item => { const reference = Object.entries(item.referenceNodeIds ?? {}).find(([, source]) => source === id)?.[0]; return { ...item, ...(reference ? removeCanvasReference(item, reference) : {}), inputNodeIds: item.inputNodeIds?.filter(source => source !== id) }; }) });
  }
  function arrange() {
    if (!ready.current || props.locked || props.saving) return;
    const sizes = new Map<string, { width: number; height: number; sourceY?: number; targetY?: number }>();
    viewport.current?.querySelectorAll<HTMLElement>(".react-flow__node[data-id]").forEach(element => {
      const id = element.dataset.id, rect = element.getBoundingClientRect(), zoom = current.current.view.zoom;
      const handleY = (selector: string) => {
        const handle = element.querySelector<HTMLElement>(selector);
        if (!handle) return undefined;
        const bounds = handle.getBoundingClientRect();
        return (bounds.top + bounds.height / 2 - rect.top) / zoom;
      };
      if (id && rect.width && rect.height) sizes.set(id, { width: rect.width / zoom, height: rect.height / zoom, sourceY: handleY('.react-flow__handle.source[data-handleid="image-output"]'), targetY: handleY('.react-flow__handle.target[data-handleid="image-input"]') });
    });
    editGroup.current = null;
    update(organizeReferenceCanvas(current.current, new Set(assets.keys()), new Set(props.assets.filter(asset => asset.kind === "image").map(asset => asset.id)), sizes));
  }
  function fit() {
    const base = current.current, items = base.items.filter(item => item.type || assets.has(item.assetId ?? item.id));
    if (!viewport.current || !items.length) { update({ ...base, view: { x: 0, y: 0, zoom: defaultZoom } }); return; }
    const width = viewport.current.clientWidth, height = viewport.current.clientHeight;
    const minX = Math.min(...items.map(item => item.x)), minY = Math.min(...items.map(item => item.y));
    const maxX = Math.max(...items.map(item => item.x + (item.type === "text" ? 356 : item.type ? 420 : 214 * (item.scale ?? 1)))), maxY = Math.max(...items.map(item => item.y + (item.type === "text" ? 236 : item.type ? 300 : 160)));
    const zoom = clampZoom(Math.min(1, (width - 64) / (maxX - minX), (height - 64) / (maxY - minY)));
    update({ ...base, view: { zoom, x: (width - (maxX - minX) * zoom) / 2 - minX * zoom, y: (height - (maxY - minY) * zoom) / 2 - minY * zoom } });
  }
  function changeZoom(factor: number) {
    const base = current.current, rect = viewport.current?.getBoundingClientRect();
    if (!rect) return;
    const zoom = clampZoom(base.view.zoom * factor), x = rect.width / 2, y = rect.height / 2;
    update({ ...base, view: { zoom, x: x - (x - base.view.x) * zoom / base.view.zoom, y: y - (y - base.view.y) * zoom / base.view.zoom } });
  }
  function setZoom(zoom: number) {
    const base = current.current, rect = viewport.current?.getBoundingClientRect();
    if (!rect) return;
    const x = rect.width / 2, y = rect.height / 2, nextZoom = clampZoom(zoom);
    update({ ...base, view: { zoom: nextZoom, x: x - (x - base.view.x) * nextZoom / base.view.zoom, y: y - (y - base.view.y) * nextZoom / base.view.zoom } });
  }
  function undo() {
    const previous = historyRef.current[historyRef.current.length - 1];
    if (!previous) return;
    historyRef.current = historyRef.current.slice(0, -1);
    setHistory(historyRef.current);
    futureRef.current = [...futureRef.current.slice(-39), current.current];
    setFuture(futureRef.current);
    editGroup.current = null;
    update({ ...current.current, items: previous.items, hiddenIds: previous.hiddenIds }, false);
  }
  function redo() {
    const next = futureRef.current[futureRef.current.length - 1];
    if (!next) return;
    futureRef.current = futureRef.current.slice(0, -1);
    setFuture(futureRef.current);
    historyRef.current = [...historyRef.current.slice(-39), current.current];
    setHistory(historyRef.current);
    editGroup.current = null;
    update({ ...current.current, items: next.items, hiddenIds: next.hiddenIds }, false);
  }
  useEffect(() => {
    const onBlur = () => { editGroup.current = null; };
    const onKeyDown = (event: KeyboardEvent) => {
      if (!latest.current.active || latest.current.locked || latest.current.saving || !ready.current || event.defaultPrevented || event.isComposing || event.altKey || !(event.ctrlKey || event.metaKey)) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable]:not([contenteditable=false])")) return;
      if (target && target !== document.body && !target.closest(".reference-canvas-stage")) return;
      const key = event.key.toLowerCase();
      if (key === "z" && !event.shiftKey) { event.preventDefault(); undo(); }
      else if (key === "y" || (key === "z" && event.shiftKey)) { event.preventDefault(); redo(); }
    };
    document.addEventListener("focusout", onBlur);
    window.addEventListener("keydown", onKeyDown);
    return () => { document.removeEventListener("focusout", onBlur); window.removeEventListener("keydown", onKeyDown); };
  }, []);
  /* Canvas nodes are intentionally independent from shot references. */
  useEffect(() => {
    let cancelled = false;
    mounted.current = true;
    void readReferenceCanvasDraft(draftKey).then(draft => {
      if (cancelled) return;
      if (draft && (draft.updatedAt ?? 0) > (current.current.updatedAt ?? 0)) {
        current.current = draft;
        setCanvas(draft);
        pendingCommit.current = draft;
        mergeTimer.current = setTimeout(flushCommit, 5000);
      }
    }).catch(() => { if (!cancelled) { draftAvailable.current = false; setDraftError(true); } }).finally(() => {
      if (!cancelled) { ready.current = true; setDraftReady(true); }
    });
    return () => { cancelled = true; mounted.current = false; };
  }, [draftKey]);
  useEffect(() => {
    if (props.initial && props.initial !== current.current && (props.initial.updatedAt ?? 0) >= (current.current.updatedAt ?? 0)) {
      current.current = props.initial;
      setCanvas(props.initial);
    }
  }, [props.initial]);
  useEffect(() => {
    const flush = () => flushCommit();
    window.addEventListener(flushReferenceCanvasEvent, flush, true);
    window.addEventListener("blur", flush, true);
    window.addEventListener("pagehide", flush, true);
    return () => {
      window.removeEventListener(flushReferenceCanvasEvent, flush, true);
      window.removeEventListener("blur", flush, true);
      window.removeEventListener("pagehide", flush, true);
      clearTimeout(mergeTimer.current);
      flushCommit();
    };
  }, []);

  return <section hidden={!props.active} className={`reference-editor-center reference-canvas-stage${props.collapsed ? " is-collapsed" : ""}`} aria-label="2D 无限画布">
    {!draftReady && <span role="status">正在恢复画布草稿…</span>}
    {draftError && <span role="alert">画布草稿不可用，修改将直接保存到项目。</span>}
    <div className="reference-canvas-toolbar"><span>2D 画布 · {visible.length} 个素材</span><button type="button" className="reference-canvas-zoom" title="恢复到 100% 缩放" onClick={() => setZoom(defaultZoom)}>{Math.round(canvas.view.zoom / defaultZoom * 100)}%</button><button type="button" aria-label="撤销画布操作" title="撤销画布操作 (Ctrl+Z)" disabled={!history.length || props.locked || props.saving} onClick={undo}>↶</button><button type="button" aria-label="重做画布操作" title="重做画布操作 (Ctrl+Y / Ctrl+Shift+Z)" disabled={!future.length || props.locked || props.saving} onClick={redo}>↷</button><button type="button" disabled={!draftReady || props.locked || props.saving} onClick={arrange}>一键整理</button><button type="button" onClick={fit}>适应全部</button><button type="button" aria-label="缩小画布" title="缩小画布" onClick={() => changeZoom(1 / 1.2)}>−</button><button type="button" aria-label="放大画布" title="放大画布" onClick={() => changeZoom(1.2)}>＋</button></div>
    <div ref={viewport} className="reference-canvas-viewport reference-flow-viewport" onDragOver={event => { if (!props.saving && event.dataTransfer.types.includes("application/x-aidy-canvas-asset")) { event.preventDefault(); event.dataTransfer.dropEffect = "copy"; } }} onDrop={event => {
      const id = event.dataTransfer.getData("application/x-aidy-canvas-asset"), asset = assets.get(id);
      if (!asset || props.saving) return;
      event.preventDefault();
      const rect = event.currentTarget.getBoundingClientRect(), view = current.current.view;
      addAsset(id, { x: (event.clientX - rect.left - view.x) / view.zoom, y: (event.clientY - rect.top - view.y) / view.zoom });
    }}>
      <ReferenceFlowCanvas canvas={canvas} availableIds={new Set(assets.keys())} imageIds={new Set(props.assets.filter(asset => asset.kind === "image").map(asset => asset.id))} disabled={!draftReady || props.saving} connectionsDisabled={!draftReady || props.locked || props.saving} onChange={next => update(next)} onEmptyContextMenu={props.onEmptyContextMenu} onNodeContextMenu={props.onNodeContextMenu} onDropReference={() => false} renderCard={(id, selected) => {
        const item = canvas.items.find(entry => entry.id === id);
        if (item?.type === "text") return <TextCanvasNode promptLibrary={props.promptLibrary} item={item} canvas={canvas} assets={props.assets} selected={selected} disabled={props.locked || props.saving} agentProviders={props.agentProviders} activeAgentProviderId={props.activeAgentProviderId} videoPosters={props.videoPosters} onGenerate={props.onGenerateText} onPreview={assetId => { const asset = assets.get(assetId); if (asset) props.onPreview(asset); }} onAddReference={assetId => { const base = current.current; const target = base.items.find(entry => entry.id === id); if (!target || !assets.has(assetId) || (target.inputNodeIds ?? []).includes(assetId)) return; const source = base.items.some(entry => entry.id === assetId) ? [] : [{ id: assetId, x: target.x - 280, y: target.y + (target.inputNodeIds?.length ?? 0) * 190 }]; update({ ...base, hiddenIds: (base.hiddenIds ?? []).filter(value => value !== assetId), items: [...base.items.map(entry => entry.id === id ? { ...entry, inputNodeIds: [...(entry.inputNodeIds ?? []), assetId] } : entry), ...source] }); }} onPatch={patch => update({ ...current.current, items: current.current.items.map(entry => entry.id === id ? { ...entry, ...patch } : entry) })} onRemove={() => update({ ...current.current, items: current.current.items.filter(entry => entry.id !== id).map(entry => ({ ...entry, inputNodeIds: entry.inputNodeIds?.filter(source => source !== id) })) })} />;
        if (item?.type === "image-generation" || item?.type === "video-generation" || item?.type === "audio-generation") return <GenerationCanvasNode promptLibrary={props.promptLibrary} canvas={canvas} item={{ ...generationDefaults[item.type], ...item }} selected={selected} disabled={props.locked || props.saving} onPatch={patch => update({ ...current.current, items: current.current.items.map(entry => entry.id === id ? { ...entry, ...patch } : entry) })} onRemove={() => update({ ...current.current, items: current.current.items.filter(entry => entry.id !== id).map(entry => ({ ...entry, inputNodeIds: entry.inputNodeIds?.filter(source => source !== id) })) })} onGenerateImage={props.onGenerateImage} onGenerateVideo={generateVideo} onGenerateAudio={props.onGenerateAudio} onCaptureVideo={props.onCaptureVideo} onAddCapture={(assetId, x, y) => { if (mounted.current && ready.current && !current.current.items.some(entry => entry.id === assetId)) { update({ ...current.current, items: [...current.current.items, { id: assetId, x, y }] }); flushCommit(); } }} videoTask={videoTasks.get(videoTaskKey(props.projectId, id))} imageProviders={props.imageProviders} activeImageProviderId={props.activeImageProviderId} imageSettingsError={props.imageSettingsError} videoProviders={props.videoProviders} activeVideoProviderId={props.activeVideoProviderId} gradioVideoDefaults={props.gradioVideoDefaults} audioProviders={props.audioProviders} activeAudioProviderId={props.activeAudioProviderId} assets={props.assets} />;
        const asset = assets.get(item?.assetId ?? id);
        if (!asset) return null;
        const openCanvasImage = () => props.onPreview(asset, savedId => {
          if (!mounted.current || !ready.current) return;
          const base = current.current, source = base.items.find(entry => entry.id === id);
          if (!source || base.items.some(entry => entry.id === savedId)) return;
          const siblings = base.items.filter(entry => entry.inputNodeIds?.includes(id)).length;
          update({ ...base, items: [...base.items, { id: savedId, x: source.x + 300 * (source.scale ?? 1), y: source.y + siblings * 200, inputNodeIds: [id] }] });
          flushCommit();
        });
        const media = asset.kind === "video"
          ? <div className="reference-canvas-card-media reference-canvas-video-media nodrag nowheel" aria-label={`播放预览 ${asset.name}`}><video className="nodrag nowheel" src={convertFileSrc(asset.localPath || asset.url)} poster={asset.localPath ? props.videoPosters[asset.localPath] : undefined} controls playsInline preload="metadata" /></div>
          : asset.kind === "audio" ? <div className="reference-canvas-card-media reference-canvas-audio-media"><CanvasAudioIcon size={28} /><audio className="nodrag nowheel" src={asset.localPath ? convertFileSrc(asset.localPath) : asset.url} controls preload="metadata" aria-label={`播放预览 ${asset.name}`} /></div>
          : <button type="button" className="reference-canvas-card-media" aria-label={`预览 ${asset.name}`} title="双击预览图片" onClick={event => { if (event.detail === 0) openCanvasImage(); }} onDoubleClick={event => { event.stopPropagation(); openCanvasImage(); }}>{props.thumbnail(asset)}</button>;
        return <article style={{ width: 214 * (item?.scale ?? 1) }} data-canvas-id={id} className={`reference-canvas-card${asset.kind === "image" ? " reference-canvas-image-card" : asset.kind === "video" ? " reference-canvas-video-card" : " reference-canvas-audio-card"}${selected ? " is-selected" : ""}`}>
          <AssetCanvasHeading name={item?.label ?? asset.name} kind={asset.kind} disabled={props.locked || props.saving} onRename={label => update({ ...current.current, items: current.current.items.map(entry => entry.id === id ? { ...entry, label } : entry) })} onRemove={() => remove(id)} />
          {media}
          {!!item?.inputNodeIds?.length && <Handle type="target" position={Position.Left} id="image-input" className="canvas-generation-port nodrag" isConnectable={false} />}
          {<Handle type="source" position={Position.Right} id="image-output" className="canvas-generation-port canvas-generation-port-right reference-canvas-image-port nodrag" aria-label={`连接参考素材 ${asset.name}`} isConnectable={!props.locked && !props.saving} isConnectableEnd={false}>+</Handle>}
        </article>;
      }} />
      {!visible.length && !canvas.items.some(item => item.type) && <div className="reference-canvas-empty"><strong>右键画布创建节点，或从项目素材添加素材</strong><span>拖动画布整理构图，滚轮缩放</span></div>}
    </div>
  </section>;
}
