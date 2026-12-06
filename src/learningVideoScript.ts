import type { LearningReferenceVideo } from './LearningVideoEditor';
import { directVideoUnsupportedReason, type LearningAnalysisService } from './learningVideoAnalysis.ts';

export function learningVideoScriptText(path: string, library: {
  learningVideoScripts?: Record<string, string>;
  learningOriginalTexts?: Record<string, { script: string; prompt: string }>;
}, outline: { id: string; script?: string }[]) {
  return library.learningVideoScripts?.[path] ?? library.learningOriginalTexts?.[path]?.script ?? outline.find(node => node.id === `learning-video:${path}`)?.script ?? '';
}

export async function generateLearningVideoScript(options: {
  reference: LearningReferenceVideo; service: LearningAnalysisService; task: string;
  signal: AbortSignal; progress: (message: string) => void;
  invoke: <T>(command: string, args: Record<string, unknown>) => Promise<T>;
  request: (source: string, command: string, input: Record<string, unknown>) => Promise<string>;
}) {
  const { reference, service, task, signal, progress, invoke, request } = options;
  const check = () => { if (signal.aborted) throw Error('已停止生成脚本。'); };
  check();
  const reason = directVideoUnsupportedReason(service, reference);
  if (reason) throw Error(reason);
  if (!task.trim()) throw Error('请先配置“学习与复刻 → 脚本”的提示词。');
  const config = { baseUrl: service.baseUrl, apiKey: service.apiKey, model: service.model };
  progress('正在检查、压缩并上传完整视频（18MB 以内）…');
  const uploaded = await invoke<{ fileId: string; url?: string }>('upload_ai_file', { input: { config, path: reference.path, compressLearningVideo: true } });
  check();
  if (!uploaded.url && !uploaded.fileId) throw Error('视频上传未返回可用的链接或文件 ID。');
  const video = uploaded.url ? { type: 'video_url', video_url: { url: uploaded.url } } : { type: 'file', file: { file_id: uploaded.fileId, filename: reference.name } };
  progress('正在根据完整视频生成脚本…');
  const raw = await request('参考视频完整视频脚本生成', 'chat_with_model', { config, messages: [{ role: 'user', content: [{ type: 'text', text: task }, video] }] });
  check();
  if (!raw.trim()) throw Error('AI 未返回脚本内容，原脚本已保留。');
  return raw.trim();
}
