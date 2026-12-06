import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import type { MusicDraft, MusicResult } from "./MusicGenerator";
import type { AiRequestLogStart } from "./requestLogs";

export const VOLC_AUDIO_ENDPOINT = "https://openspeech.bytedance.com/api/v3/tts/create";
export type VolcAudioOptions = { format: "wav" | "mp3" | "ogg_opus"; sampleRate: number; speechRate: number; loudnessRate: number; pitchRate: number; speaker: string; referencePaths: string[] };
export const defaultVolcAudioOptions: VolcAudioOptions = { format: "mp3", sampleRate: 44100, speechRate: 0, loudnessRate: 0, pitchRate: 0, speaker: "", referencePaths: [] };
export function useVolcAudioGeneration({ projectId, ready, service, onResult, onAccepted, onLogStart, onLogFinish }: {
  projectId: string; ready: boolean; service?: { name: string; baseUrl: string; model: string; apiKey: string };
  onResult: (result: MusicResult) => Promise<void>; onAccepted: (draft: MusicDraft, requestId: string) => Promise<void>;
  onLogStart: (entry: AiRequestLogStart) => Promise<string>; onLogFinish: (id: string, status: "success" | "error", error?: string) => Promise<void>;
}) {
  const key = `ai-director-volc-audio:${projectId}`;
  const [draft, setDraft] = useState<{ prompt: string; options: VolcAudioOptions }>(() => {
    try { const saved = JSON.parse(localStorage.getItem(key) ?? "null"); return { prompt: typeof saved?.prompt === "string" ? saved.prompt : "", options: { ...defaultVolcAudioOptions, ...saved?.options } }; } catch { return { prompt: "", options: { ...defaultVolcAudioOptions } }; }
  });
  const pendingKey = `${key}:pending`;
  const [pending, setPending] = useState<MusicResult | null>(() => { try { return JSON.parse(localStorage.getItem(pendingKey) ?? "null"); } catch { return null; } });
  const [busy, setBusy] = useState(false), [paused, setPaused] = useState(Boolean(pending));
  const [message, setMessage] = useState(pending ? "音频已生成，点击恢复保存到素材库。" : ""), [error, setError] = useState("");
  const [result, setResult] = useState<MusicResult | null>(null), [cancelling, setCancelling] = useState(false);
  const active = useRef<{ id: string; started: boolean; cancelled: boolean } | null>(null);
  const lock = useRef(false);
  useEffect(() => { localStorage.setItem(key, JSON.stringify(draft)); }, [key, draft]);
  const setPrompt = (prompt: string) => setDraft(current => ({ ...current, prompt }));
  const setOptions = (patch: Partial<VolcAudioOptions>) => setDraft(current => ({ ...current, options: { ...current.options, ...patch } }));
  const archive = async (file: MusicResult) => {
    await onResult(file);
    await onLogFinish(file.requestId!, "success");
    localStorage.removeItem(pendingKey); setPending(null); setPaused(false); setResult(file); setMessage("已保存到素材库的“音频”分类，可在剪辑页拖入时间线。");
  };
  const resume = async () => {
    if (!pending || lock.current || !ready) return;
    lock.current = true; setBusy(true); setError("");
    try { await archive(pending); } catch (err) { setError(`保存失败：${String(err)}。生成结果已保留，可恢复保存。`); }
    finally { lock.current = false; setBusy(false); }
  };
  const submit = async () => {
    if (lock.current || !ready || pending) { if (pending) setError("请先恢复保存已生成的音频。"); return false; }
    if (!service?.apiKey.trim() || !service.baseUrl.trim() || !service.model.trim()) { setError("请先配置火山音频 API 地址、模型与 API Key。"); return false; }
    const prompt = draft.prompt.trim();
    if (!prompt || Array.from(prompt).length > 3000) { setError("请填写 1～3000 个字符的音频提示词。"); return false; }
    lock.current = true; setBusy(true); setPaused(false); setError(""); setResult(null); setMessage("正在请求火山生成音频，最长可能需要 5 分钟…");
    const current = { id: crypto.randomUUID(), started: false, cancelled: false }; active.current = current;
    let logId: string | undefined; let generated = false;
    try {
      const input = { projectId, requestId: current.id, baseUrl: service.baseUrl, apiKey: service.apiKey, model: service.model, prompt, options: structuredClone(draft.options) };
      logId = await onLogStart({ source: "音频生成", command: "generate_volc_audio", provider: service.name, model: service.model, baseUrl: service.baseUrl, request: { command: "generate_volc_audio", input: { ...input, apiKey: "[已隐藏]" } } });
      const accepted: MusicDraft = { mode: "audio", prompt, lyrics: "", audioPath: "", volcAudio: input.options };
      await onAccepted(accepted, logId);
      if (current.cancelled) throw Error("已取消音频提交。");
      current.started = true;
      const file = await invoke<{ id: string; path: string; byteSize: number }>("generate_volc_audio", { input });
      generated = true;
      const saved: MusicResult = { ...file, name: `音频生成 · ${prompt.slice(0, 24)}`, style: prompt, mode: "audio", provider: service.name, requestId: logId, draft: accepted };
      localStorage.setItem(pendingKey, JSON.stringify(saved)); setPending(saved);
      setPrompt(""); setMessage("音频已生成，正在保存到项目素材库…");
      await archive(saved);
      return true;
    } catch (err) {
      if (generated) { setPaused(true); setError(`音频已生成，保存失败：${String(err)}。点击恢复保存，不会重新生成。`); }
      else { setError(String(err)); setMessage(""); if (logId) await onLogFinish(logId, "error", String(err)); }
      return false;
    } finally { active.current = null; lock.current = false; setBusy(false); setCancelling(false); }
  };
  const cancel = async () => {
    const current = active.current; if (!current || cancelling) return;
    current.cancelled = true; setCancelling(true);
    try { if (current.started) await invoke("stop_volc_audio", { requestId: current.id }); setMessage("正在停止本次请求；服务端已开始的生成可能仍会计费。"); }
    catch (err) { setError(String(err)); setCancelling(false); }
  };
  const selectReferences = async () => {
    if (busy) return;
    try {
      const files = await open({ multiple: true, filters: [{ name: "参考音频或图片", extensions: ["wav", "mp3", "pcm", "ogg", "opus", "jpg", "jpeg", "png", "webp"] }] });
      if (!files) return;
      const paths = [...new Set([...draft.options.referencePaths, ...(Array.isArray(files) ? files : [files])])];
      const images = paths.filter(path => /\.(jpe?g|png|webp)$/i.test(path));
      if (paths.length > 3 || images.length && paths.length !== 1) throw Error("最多选择 3 条参考音频或 1 张参考图片，不能混用。");
      setOptions({ referencePaths: paths, speaker: "" }); setError("");
    } catch (err) { setError(String(err)); }
  };
  return { state: { mode: "audio" as const, prompt: draft.prompt, setPrompt, lyrics: "", audioPath: "", busy, submitting: busy, paused, message, error, result, cancelling, submit, cancel, resume, selectSource: selectReferences, restoreDraft: (value: MusicDraft) => { setDraft({ prompt: value.prompt, options: value.volcAudio ?? { ...defaultVolcAudioOptions } }); } }, controls: { options: draft.options, setOptions, selectReferences, removeReference: (path: string) => setOptions({ referencePaths: draft.options.referencePaths.filter(item => item !== path) }) } };
}
