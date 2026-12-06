import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { musicModeLabels, type MusicGeneration, type MusicMode } from "./MusicGenerator";
import { GenerationSettingsButton } from "./GenerationSettingsButton";
import type { MusicLimitMode, MusicParameters } from "./musicParameters";

export type MusicSettingsPanelProps = {
  idPrefix?: string;
  mode: MusicMode;
  value: MusicParameters;
  disabled: boolean;
  sourceReady?: boolean;
  sourceDuration?: number;
  onModeChange: (mode: MusicMode) => void;
  onChange: (value: MusicParameters) => void;
};

export function MusicSettings({ music, disabled }: { music: MusicGeneration; disabled: boolean }) {
  const { parameters: value, setParameters: onChange, mode } = music;
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState({ left: 0, top: 0, width: 312, maxHeight: window.innerHeight - 16 });
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!open) return;
    const composer = trigger.current?.closest(".ai-compose-box");
    const place = () => {
      const anchor = trigger.current?.getBoundingClientRect();
      const bounds = composer?.getBoundingClientRect();
      const menu = panel.current?.getBoundingClientRect();
      if (!anchor || !menu) return;
      const width = Math.min(312, bounds?.width ?? 312, window.innerWidth - 16);
      const maxHeight = Math.max(0, Math.min(anchor.top - 16, window.innerHeight - 16));
      setPosition({ width, maxHeight, left: Math.max(8, Math.min((bounds?.right ?? anchor.right) - width, window.innerWidth - width - 8)), top: Math.max(8, anchor.top - Math.min(menu.height, maxHeight) - 8) });
    };
    const outside = (event: PointerEvent) => { if (!trigger.current?.contains(event.target as Node) && !panel.current?.contains(event.target as Node)) setOpen(false); };
    const keydown = (event: KeyboardEvent) => { if (event.key === "Escape") { event.stopPropagation(); setOpen(false); trigger.current?.focus(); } };
    place();
    const observer = new ResizeObserver(place);
    if (panel.current) observer.observe(panel.current);
    if (composer) observer.observe(composer);
    if (trigger.current) observer.observe(trigger.current);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", keydown);
    return () => { observer.disconnect(); window.removeEventListener("resize", place); window.removeEventListener("scroll", place, true); document.removeEventListener("pointerdown", outside); document.removeEventListener("keydown", keydown); };
  }, [open]);
  return <>
    <GenerationSettingsButton ref={trigger} kind="music" summary={music.cloudAudio ? `音频 · ${music.cloudAudio.options.format.toUpperCase()}` : `${musicModeLabels[mode]} · ${value.durationMode === "auto" ? "自动" : `${value.duration}s`}`} aria-label="设置音乐参数" aria-expanded={open} aria-controls={open ? "music-settings" : undefined} title={music.cloudAudio ? "设置音频格式、采样率、语速、音量和音调" : `设置${musicModeLabels[mode]}参数 · 时长${value.durationMode === "auto" ? "自动" : `上限 ${value.duration} 秒`} · 长度${value.tokensMode === "auto" ? "自动" : `上限 ${value.tokens} tokens`}`} onClick={() => setOpen(current => !current)} />
    {open && createPortal(<div id="music-settings" ref={panel} className="ai-music-settings-popover" style={position} role="dialog" aria-label="音乐生成设置">
      {music.cloudAudio ? <VolcAudioSettings music={music} disabled={disabled} /> : <MusicSettingsPanel mode={mode} value={value} disabled={disabled} sourceReady={music.sourceReady} sourceDuration={music.sourceDuration} onModeChange={music.setMode} onChange={onChange} />}
    </div>, document.body)}
  </>;
}

export function MusicSettingsPanel({ idPrefix = "music", mode, value, disabled, sourceReady = false, sourceDuration, onModeChange, onChange }: MusicSettingsPanelProps) {
  const panelId = `${idPrefix}-mode-panel`;
  return <><div className="music-mode-tabs" role="tablist" aria-label="音乐创作模式">{(["song", "instrumental", "cover"] as MusicMode[]).map(item => <button key={item} id={`${idPrefix}-tab-${item}`} type="button" role="tab" aria-selected={mode === item} aria-controls={panelId} disabled={disabled} onClick={() => onModeChange(item)} onKeyDown={event => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key) || disabled) return;
    event.preventDefault();
    const modes: MusicMode[] = ["song", "instrumental", "cover"];
    const index = event.key === "Home" ? 0 : event.key === "End" ? 2 : (modes.indexOf(item) + (event.key === "ArrowRight" ? 1 : 2)) % 3;
    onModeChange(modes[index]); document.getElementById(`${idPrefix}-tab-${modes[index]}`)?.focus();
  }}>{musicModeLabels[item]}</button>)}</div>
  <div id={panelId} role="tabpanel" aria-labelledby={`${idPrefix}-tab-${mode}`}>
    <header><strong>{musicModeLabels[mode]}</strong><span>{mode === "instrumental" ? "无人声背景音乐" : mode === "song" ? "音乐风格 + 歌词" : "原音频 + 歌词 + 目标风格"}</span></header>
    <div className="bgm-parameter-grid" key={mode}>
      <Parameter label="随机种子" hint="-1 为随机" value={value.seed} min={-1} max={2147483647} disabled={disabled} onChange={seed => onChange({ ...value, seed })} />
      <LimitParameter label="时长上限（秒）" modeLabel="时长" mode={value.durationMode} onModeChange={durationMode => onChange({ ...value, durationMode })} hint={value.durationMode === "manual" ? "达到上限即停止" : mode !== "cover" ? "自然结束，最长 10 分钟" : !sourceReady ? "优先参考原音频时长" : sourceDuration ? `参考原音频 ${Math.ceil(sourceDuration)} 秒，最长 10 分钟` : "时长读取失败，按自然结束"} value={value.duration} min={1} max={600} disabled={disabled} onChange={duration => onChange({ ...value, duration })} />
      <Parameter label="采样步数" hint="通常越高耗时越长" value={value.steps} min={1} max={100} disabled={disabled} onChange={steps => onChange({ ...value, steps })} />
      <LimitParameter label="长度上限（tokens）" modeLabel="长度" mode={value.tokensMode} onModeChange={tokensMode => onChange({ ...value, tokensMode })} hint={value.tokensMode === "auto" ? "编曲自然结束，保留安全上限" : "控制音乐编曲长度"} value={value.tokens} min={1} max={20000} disabled={disabled} onChange={tokens => onChange({ ...value, tokens })} />
    </div>
  </div></>;
}

function VolcAudioSettings({ music, disabled }: { music: MusicGeneration; disabled: boolean }) {
  const cloud = music.cloudAudio!;
  const { options: value, setOptions } = cloud;
  const rates = value.format === "ogg_opus" ? [48000] : value.format === "wav" ? [8000,16000,24000,32000,40000,44100,48000] : [8000,16000,24000,32000,44100,48000];
  return <>
    <header><strong>火山音频生成</strong><span>最长 120 秒，可在提示词中描述时长和时间安排</span></header>
    <div className="bgm-parameter-grid">
      <label><span>输出格式</span><select aria-label="音频输出格式" disabled={disabled} value={value.format} onChange={event => { const format = event.target.value as typeof value.format; setOptions({ format, sampleRate: format === "ogg_opus" ? 48000 : format === "wav" ? 40000 : 44100 }); }}><option value="mp3">MP3</option><option value="wav">WAV</option><option value="ogg_opus">Ogg Opus</option></select></label>
      <label><span>采样率（Hz）</span><select aria-label="音频采样率" disabled={disabled} value={value.sampleRate} onChange={event => setOptions({ sampleRate: Number(event.target.value) })}>{rates.map(rate => <option key={rate} value={rate}>{rate}</option>)}</select></label>
      <Parameter label="语速" hint="0 为原速" value={value.speechRate} min={-50} max={100} disabled={disabled} onChange={speechRate => setOptions({ speechRate })} />
      <Parameter label="音量" hint="0 为原音量" value={value.loudnessRate} min={-50} max={100} disabled={disabled} onChange={loudnessRate => setOptions({ loudnessRate })} />
      <Parameter label="音调" hint="0 为原音调" value={value.pitchRate} min={-12} max={12} disabled={disabled} onChange={pitchRate => setOptions({ pitchRate })} />
      <label><span>音色 ID（可选）</span><input aria-label="音频音色 ID" value={value.speaker} disabled={disabled || value.referencePaths.length > 0} placeholder="服务商音色 ID" onChange={event => setOptions({ speaker: event.target.value })} /></label>
    </div>
    <p className="settings-help">参考音频最多 3 条，每条不超过 30 秒、10MB，在提示词中用 @音频1、@音频2 引用；或选择 1 张不超过 10MB 的图片。音色 ID 与参考文件择一使用。</p>
  </>;
}

type ParameterProps = { label: string; hint: string; value: number; min: number; max: number; disabled: boolean; onChange: (value: number) => void };

function Parameter(props: ParameterProps) {
  return <label><span>{props.label}</span><ParameterInput {...props} /><small>{props.hint}</small></label>;
}

function LimitParameter({ mode, modeLabel, onModeChange, ...props }: ParameterProps & { mode: MusicLimitMode; modeLabel: string; onModeChange: (mode: MusicLimitMode) => void }) {
  return <div className="music-limit-parameter"><span>{props.label}</span><div className="music-limit-control">
    <select aria-label={`音乐 ${modeLabel}模式`} value={mode} disabled={props.disabled} onChange={event => onModeChange(event.currentTarget.value as MusicLimitMode)}><option value="auto">自动</option><option value="manual">手动</option></select>
    {mode === "manual" && <ParameterInput {...props} />}
  </div><small>{props.hint}</small></div>;
}

function ParameterInput({ label, value, min, max, disabled, onChange }: ParameterProps) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  return <input type="number" aria-label={`音乐 ${label}`} min={min} max={max} step={1} value={draft} disabled={disabled} onChange={event => {
    setDraft(event.target.value);
    const next = event.target.valueAsNumber;
    if (Number.isInteger(next) && next >= min && next <= max) onChange(next);
  }} onBlur={() => { const next = Number(draft); const valid = draft.trim() && Number.isFinite(next) ? Math.min(max, Math.max(min, Math.round(next))) : value; setDraft(String(valid)); onChange(valid); }} />;
}
