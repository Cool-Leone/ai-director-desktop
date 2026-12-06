import { manjuDurationOptions, selectedManjuModel, type ManjuService } from "./manjuVideo";
import { VideoResolutionSettings, normalizedVideoResolution, type VideoResolution } from "./VideoGenerationSettings";

export function ManjuVideoControls({ service, duration, ratio, resolution, onDuration, onRatio, onResolution, disabled = false, storyboard = false }: {
  service: ManjuService; duration: string; ratio: string; resolution?: VideoResolution; onDuration: (value: string) => void; onRatio: (value: string) => void; onResolution?: (value: VideoResolution) => void; disabled?: boolean; storyboard?: boolean;
}) {
  const model = selectedManjuModel(service);
  const options = manjuDurationOptions(model);
  return <section className="ai-video-setting-group manju-video-controls">
    <span>漫剧创作 · {model?.name ?? "请刷新模型目录"}</span>
    <VideoResolutionSettings value={normalizedVideoResolution(resolution ?? "auto", service)} service={service} onChange={onResolution ?? (() => undefined)} disabled={disabled || !model} />
    <label>比例 <select aria-label="漫剧创作视频比例" value={ratio} disabled={disabled || !model} onChange={event => onRatio(event.target.value)}><option value="">模型默认{model?.ratio ? `（${model.ratio}）` : ""}</option>{ratio && !model?.accepted_ratios.includes(ratio) && <option value={ratio} disabled>{ratio}（不支持，请重选）</option>}{model?.accepted_ratios.map(value => <option key={value} value={value}>{value}</option>)}</select></label>
    <label>时长 <select aria-label="漫剧创作视频时长" value={duration} disabled={disabled || !model} onChange={event => onDuration(event.target.value)}><option value="">{storyboard ? "自动读取每镜标题" : `模型默认${model ? `（${model.seconds} 秒）` : ""}`}</option>{duration && !options.includes(Number(duration)) && <option value={duration} disabled>{duration} 秒（不支持，请重选）</option>}{options.map(value => <option key={value} value={value}>{value} 秒</option>)}</select></label>
    {model && <small>{model.resolution} · 最多 {model.capabilities.image_reference ? Math.min(model.capabilities.max_images, model.capabilities.max_total_references) : 0} 张参考图{storyboard ? "；自动时长向上匹配可选秒数" : ""}</small>}
  </section>;
}
