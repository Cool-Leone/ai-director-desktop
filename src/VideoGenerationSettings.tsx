export type VideoResolution = "auto" | "480p" | "720p" | "1080p";

export const VIDEO_RESOLUTIONS: VideoResolution[] = ["auto", "480p", "720p", "1080p"];

export type VideoResolutionService = { videoApiFormat?: string; model?: string; manjuModels?: Array<{ id?: string; model_id?: string; model?: string; resolution?: string }> };

/** All providers share the same four semantic resolution options. */
export function supportedVideoResolutions(_service?: VideoResolutionService): VideoResolution[] {
  return VIDEO_RESOLUTIONS;
}

export function normalizedVideoResolution(value: string | undefined, _service?: VideoResolutionService): VideoResolution {
  const lowered = String(value ?? "").toLowerCase() as VideoResolution;
  return VIDEO_RESOLUTIONS.includes(lowered) ? lowered : "auto";
}

export function VideoResolutionSettings({ value, service, onChange, disabled = false }: {
  value: VideoResolution;
  service?: VideoResolutionService;
  onChange: (value: VideoResolution) => void;
  disabled?: boolean;
}) {
  const supported = supportedVideoResolutions(service);
  return <section className="ai-video-setting-group video-resolution-settings" aria-label="视频分辨率">
    <span>分辨率</span>
    <div className="video-resolution-options" role="group" aria-label="视频分辨率">
      {VIDEO_RESOLUTIONS.map(option => {
        const available = supported.includes(option);
        const title = option === "auto" ? "使用当前比例的推荐分辨率" : `生成 ${option} 视频`;
        return <button type="button" key={option} className={value === option ? "active" : ""} aria-pressed={value === option} disabled={disabled || !available} title={available ? title : `当前供应商不支持 ${option}`} onClick={() => onChange(option)}>{option === "auto" ? "自动" : option}</button>;
      })}
    </div>
  </section>;
}
