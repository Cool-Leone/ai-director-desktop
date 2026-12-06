import { VideoResolutionSettings, type VideoResolution, type VideoResolutionService } from "./VideoGenerationSettings";
import { normalizeGradioVideoSettings, type GradioVideoSettings } from "./gradioVideoSizes";

type RatioOption = { value: string; label: string; shape: string };

export function VideoRatioSettings({ options, ratio, onRatioChange, resolution, onResolutionChange, minimax, service, gradioSettings: _gradioSettings, onGradioChange, disabled = false }: {
  options: RatioOption[];
  ratio: string;
  onRatioChange: (value: string) => void;
  resolution?: VideoResolution;
  onResolutionChange?: (value: VideoResolution) => void;
  minimax: boolean;
  service?: VideoResolutionService;
  gradioSettings?: GradioVideoSettings;
  onGradioChange?: (settings: GradioVideoSettings) => void;
  disabled?: boolean;
}) {
  const commonRatios = ["", "16:9", "9:16", "21:9"].flatMap(value => options.filter(option => option.value === value));
  const changeRatio = (value: string) => {
    onRatioChange(value);
    if (minimax) onGradioChange?.(normalizeGradioVideoSettings(value || "16:9"));
  };
  return <div className="video-settings-top">
    <div className="video-settings-left">
      <section className="ai-video-setting-group video-common-ratio" aria-label="视频比例">
        <span>比例</span>
        <div className="ai-video-ratio-grid">{commonRatios.map(option => <button type="button" key={option.label} className={ratio === option.value ? "active" : ""} aria-pressed={ratio === option.value} disabled={disabled} onClick={() => changeRatio(option.value)} title={option.value ? `使用 ${option.label}` : "由视频供应商自动决定比例"}><i className={`ratio-shape ${option.shape}`} /><b>{option.label}</b></button>)}</div>
      </section>
      <VideoResolutionSettings value={resolution ?? "auto"} onChange={value => onResolutionChange?.(value)} disabled={disabled} service={service} />
    </div>
  </div>;
}
