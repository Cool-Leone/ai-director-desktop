import type { LearningReferenceVideo } from "./LearningVideoEditor";
import { defaultLearningVideoPrompt } from "./learningVideoPrompt.ts";
import { learningAnalysisPlainText } from "./learningAnalysisText.ts";

export type LearningAnalysisService = { id: string; baseUrl: string; apiKey: string; model: string; localUnified?: boolean; agentApiFormat?: "deepseek-web-chat"; deepseekThinking?: boolean; deepseekSearch?: boolean };
export function directVideoUnsupportedReason(service?: LearningAnalysisService, reference?: LearningReferenceVideo) {
  if (!service) return "请先配置并选择 AgentAPI 服务。";
  if (service.agentApiFormat || service.localUnified) return "当前 Agent 不支持视频附件，请选择支持视频的 AgentAPI 服务。";
  if (reference && reference.byteSize > 200 * 1024 * 1024) return "完整视频超过 200MB，请先压缩后重新导入。";
  return "";
}
type Options = { service: LearningAnalysisService; reference: LearningReferenceVideo; systemPrompt?: string; signal: AbortSignal; progress: (message: string) => void; invoke: <T>(command: string, args: Record<string, unknown>) => Promise<T>; request: (source: string, command: string, input: Record<string, unknown>) => Promise<string> };
export async function analyzeLearningReferenceVideo(options: Options): Promise<string> {
  const { service, reference, signal, progress, invoke, request } = options;
  const check = () => { if (signal.aborted) throw Error("已停止视频分析。"); };
  check();
  const reason = directVideoUnsupportedReason(service, reference);
  if (reason) throw Error(reason);
  const config = { baseUrl: service.baseUrl, apiKey: service.apiKey, model: service.model };
  const task = options.systemPrompt?.trim() || defaultLearningVideoPrompt;
  const upload = async (path: string, name: string) => {
    check();
    const result = await invoke<{ fileId: string; url?: string }>("upload_ai_file", { input: { config, path, compressLearningVideo: true } });
    check();
    if (!result.url && !result.fileId) throw Error("视频上传未返回可用的链接或文件 ID。");
    return result.url ? { type: "video_url", video_url: { url: result.url } } : { type: "file", file: { file_id: result.fileId, filename: name } };
  };
  const send = async (source: string, prompt: string, videos: Record<string, unknown>[] = []) => {
    check();
    const raw = await request(source, "chat_with_model", { config, messages: [{ role: "user", content: videos.length ? [{ type: "text", text: prompt }, ...videos] : prompt }] });
    check();
    const result = learningAnalysisPlainText(raw);
    if (!result.trim()) throw Error("AI 未返回分析内容，原文本已保留。");
    return result;
  };
  progress("正在检查、压缩并上传完整视频（18MB 以内）…");
  const fullVideo = await upload(reference.path, reference.name);
  progress("正在分析完整视频…");
  return send("参考视频完整视频分析", task, [fullVideo]);
}
