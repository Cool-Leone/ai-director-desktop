import { invoke } from "@tauri-apps/api/core";
import { storyboardVideoSeconds } from "./storyboardDuration.ts";

export const MANJU_DEFAULT_MODEL = "mj-video-seedance-2-0-720p-r01";
export const MANJU_DEFAULT_NAME = "Seedance 2.0 · 720P · 线路01";
export type ManjuModel = {
  id: string; model_id: string; model?: string; name: string; product_type: string;
  price: number; pricing_unit: string; price_version: string; resolution: string;
  seconds: number; duration_options: number[]; duration_min: number; duration_max: number;
  accepted_ratios: string[]; ratio: string; description: string;
  capabilities: { image_reference: boolean; max_images: number; max_total_references: number; video_reference?: boolean; audio_reference?: boolean };
};
export type ManjuService = { baseUrl: string; apiKey: string; model: string; videoApiFormat?: string; manjuModels?: ManjuModel[] };
export function selectedManjuModel(service?: ManjuService): ManjuModel | undefined {
  return service?.manjuModels?.find(model => [model.id, model.model_id, model.model].includes(service.model));
}
export function manjuDurationOptions(model?: ManjuModel): number[] {
  const options = model?.duration_options?.filter(n => Number.isInteger(n) && n > 0) ?? [];
  if (options.length) return [...new Set(options)].sort((a, b) => a - b);
  if (model && model.duration_min > 0 && model.duration_max >= model.duration_min && model.duration_max - model.duration_min < 120)
    return Array.from({ length: model.duration_max - model.duration_min + 1 }, (_, i) => model.duration_min + i);
  return model && model.seconds > 0 ? [model.seconds] : [];
}
export function manjuPrice(model: ManjuModel, seconds?: number): string {
  // Convert the published decimal price to ten-thousandths before multiplying.
  const units = Math.round(Number(model.price) * 10000);
  const total = model.pricing_unit === "per_second" && seconds ? units * seconds : units;
  return `¥${(total / 10000).toFixed(4).replace(/0+$/, "").replace(/\.$/, "")}${model.pricing_unit === "per_second" && !seconds ? " / 秒" : " / 次"}`;
}
export function manjuStoryboardSeconds(prompt: string, manual: string, model?: ManjuModel): string {
  // Parse headings using the existing parser, with this provider's own range.
  const options = manjuDurationOptions(model);
  if (!options.length) throw new Error("请先在漫剧创作设置中刷新模型目录。");
  const seconds = Number(storyboardVideoSeconds(prompt, manual, 1, Math.max(...options)));
  const selected = manual ? options.find(n => n === seconds) : options.find(n => n >= seconds);
  if (!selected) throw new Error(`当前模型支持 ${options.join(" / ")} 秒，请调整本镜时长。`);
  return String(selected);
}
export function manjuPrompt(prompt: string): string {
  // The shared prompt builder already annotates subjects in upload order.
  return prompt.replace(/@图片(\d+)/g, "@Image$1").replace(/(^|\n)图片(\d+)是/g, "$1@Image$2是");
}
export async function prepareManjuVideo(service: ManjuService, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (service.videoApiFormat !== "manju" || input.manjuResume || input.taskId) return input;
  const model = await invoke<ManjuModel>("manju_model_detail", { config: { baseUrl: service.baseUrl, apiKey: service.apiKey, model: service.model } });
  const seconds = input.seconds ? Number(input.seconds) : model.seconds;
  if (!manjuDurationOptions(model).includes(seconds)) throw new Error(`当前模型支持 ${manjuDurationOptions(model).join(" / ")} 秒，请调整时长。`);
  if (input.aspectRatio && !model.accepted_ratios.includes(String(input.aspectRatio))) throw new Error("当前模型不支持所选比例，请调整视频设置。");
  const images = Array.isArray(input.referenceImages) ? input.referenceImages : [];
  if (images.length && (!model.capabilities.image_reference || images.length > Math.min(model.capabilities.max_images, model.capabilities.max_total_references)))
    throw new Error(`当前模型最多支持 ${model.capabilities.image_reference ? Math.min(model.capabilities.max_images, model.capabilities.max_total_references) : 0} 张参考图。`);
  const previous = selectedManjuModel(service);
  if ((!previous || Number(previous.price) !== Number(model.price) || previous.pricing_unit !== model.pricing_unit) &&
    !window.confirm(`${model.name}\n${seconds} 秒，预计费用 ${manjuPrice(model, seconds)}。${previous ? "模型报价已变化。" : ""}\n确定提交生成吗？`)) throw new Error("已取消生成，未提交任务。");
  return { ...input, prompt: manjuPrompt(String(input.prompt ?? "")), seconds: String(seconds), aspectRatio: input.aspectRatio || model.ratio,
    priceVersion: model.price_version, requestId: crypto.randomUUID() };
}
