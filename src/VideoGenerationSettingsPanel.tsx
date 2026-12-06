import { ManjuVideoControls } from "./ManjuVideoControls";
import { VideoRatioSettings } from "./VideoRatioSettings";
import type { VideoResolution } from "./VideoGenerationSettings";
import { normalizeGradioVideoSettings, type GradioVideoSettings } from "./gradioVideoSizes";

export type VideoSettingsProvider = {
  id: string;
  name: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  configured?: boolean;
  videoApiFormat?: string;
  manjuModels?: Parameters<typeof ManjuVideoControls>[0]["service"]["manjuModels"];
};

export type VideoRatioOption = { value: string; label: string; shape: string };

export const videoRatioOptions: VideoRatioOption[] = [
  { value: "", label: "自动", shape: "auto" },
  { value: "16:9", label: "16:9", shape: "landscape-wide" },
  { value: "9:16", label: "9:16", shape: "portrait-tall" },
  { value: "21:9", label: "21:9", shape: "ultrawide" },
];

type VideoGenerationSettingsPanelProps = {
  service?: VideoSettingsProvider;
  ratio: string;
  resolution: VideoResolution;
  duration: string;
  durationSpecified?: boolean;
  gradioSettings: GradioVideoSettings;
  onRatio: (value: string) => void;
  onResolution: (value: VideoResolution) => void;
  onDuration: (value: string) => void;
  onDurationSpecified?: (value: boolean) => void;
  onGradioChange: (settings: GradioVideoSettings) => void;
  disabled?: boolean;
  storyboard?: boolean;
  className?: string;
};

function durationValue(value: string) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? Math.max(4, Math.min(30, parsed)) : 8;
}

export function VideoGenerationSettingsPanel({ service, ratio, resolution, duration, durationSpecified = Boolean(duration), gradioSettings, onRatio, onResolution, onDuration, onDurationSpecified, onGradioChange, disabled = false, storyboard = false, className = "" }: VideoGenerationSettingsPanelProps) {
  const isGradio = service?.videoApiFormat === "gradio-minimax-h3";
  const minimum = 4;
  const displayed = durationValue(duration);
  const progress = ((displayed - minimum) / (30 - minimum)) * 100;
  const setSpecified = (next: boolean) => {
    onDurationSpecified?.(next);
    if (next && !duration) onDuration("8");
    if (!next) onDuration("");
  };
  const controls = service?.videoApiFormat === "manju" ? <ManjuVideoControls service={service} storyboard={storyboard} duration={duration} ratio={ratio} resolution={resolution} onDuration={onDuration} onRatio={onRatio} onResolution={onResolution} disabled={disabled} /> : <VideoRatioSettings options={videoRatioOptions} ratio={ratio} onRatioChange={onRatio} resolution={resolution} onResolutionChange={onResolution} service={service} minimax={isGradio} gradioSettings={gradioSettings} onGradioChange={onGradioChange} disabled={disabled} />;
  return <div className={`video-generation-settings-panel ${className}`.trim()}>
    {controls}
    {service?.videoApiFormat !== "manju" && <section className={`ai-video-setting-group ai-video-duration-group ${durationSpecified ? "" : "disabled"}`}>
      <div className="ai-video-duration-heading"><span>时长</span><strong>{durationSpecified ? `${displayed}s` : "自动"}</strong><button type="button" className={`ai-duration-toggle ${durationSpecified ? "active" : ""}`} disabled={disabled || !onDurationSpecified} role="switch" aria-checked={durationSpecified} aria-label="指定视频时长" title={durationSpecified ? "已发送时长参数，点击改为自动模式" : "不发送时长参数，点击指定时长"} onClick={() => setSpecified(!durationSpecified)}><i /></button></div>
      <div className="ai-duration-slider"><input type="range" min={minimum} max="30" step={1} disabled={disabled || !durationSpecified} value={displayed} style={{ "--duration-progress": `${progress}%` } as React.CSSProperties} aria-label={storyboard ? "分镜视频时长" : "视频时长滑块"} onChange={event => onDuration(event.target.value)} /><div className="ai-duration-markers" aria-hidden="true">{Array.from({ length: 10 }, (_, index) => <i key={index} />)}</div></div>
      <div className="ai-duration-range-labels"><span>4s</span><span>30s</span></div>
      {!durationSpecified && <small>{storyboard ? "自动读取每镜标题中的总时长（4–30 秒）" : "自动使用供应商默认时长"}</small>}
    </section>}
  </div>;
}

export function defaultGradioVideoSettings() {
  return normalizeGradioVideoSettings();
}
