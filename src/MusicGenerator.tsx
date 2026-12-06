import { useEffect, useRef, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import type { AiRequestLogStart } from "./requestLogs";
import { normalizeMusicPreferences, resolveMusicLimits, type MusicParameters, type MusicPreferences } from "./musicParameters";
import "./MusicGenerator.css";
import { useVolcAudioGeneration, type VolcAudioOptions } from "./VolcAudioGenerator";

export type MusicMode = "song" | "instrumental" | "cover" | "audio";
export const musicModeLabels: Record<MusicMode, string> = { audio: "音频生成", song: "歌曲创作", instrumental: "纯音乐", cover: "歌曲翻唱" };
export type MusicDraft = { mode: MusicMode; prompt: string; lyrics: string; audioPath: string; volcAudio?: VolcAudioOptions };
export type MusicResult = { id: string; path: string; byteSize: number; style: string; name: string; requestId?: string; provider?: string; mode?: MusicMode; draft?: MusicDraft };
export { defaultMusicParameters, type MusicParameters } from "./musicParameters";
type Preferences = MusicPreferences;
const modes: MusicMode[] = ["song", "instrumental", "cover"];
type Service = { id: string; name: string; baseUrl: string; model: string; apiKey: string; audioApiFormat?: "volc-audio" | "volc-asr" };
type Task = { task_id: string; status: string; message: string; seed?: number };
type Job = { taskId: string; baseUrl: string; style: string; name: string; logId: string; mode?: MusicMode; draft?: MusicDraft };
const terminal = (status: string) => ["complete", "error", "cancelled"].includes(status);

export function useMusicGeneration({ projectId, ready, service, onResult, onAccepted, onLogStart, onLogFinish }: {
  projectId: string; ready: boolean; service?: Service;
  onResult: (result: MusicResult) => Promise<void>;
  onAccepted: (draft: MusicDraft, requestId: string) => Promise<void>;
  onLogStart: (entry: AiRequestLogStart) => Promise<string>;
  onLogFinish: (id: string, status: "success" | "error", error?: string) => Promise<void>;
}) {
  const cloud = service?.audioApiFormat === "volc-audio";
  const volc = useVolcAudioGeneration({ projectId, ready, service, onResult, onAccepted, onLogStart, onLogFinish });
  const storageKey = `ai-director-music-job:${projectId}`;
  const [job, setJob] = useState<Job | null>(() => {
    try { const value = JSON.parse(localStorage.getItem(storageKey) ?? "null"); return value?.taskId && value?.baseUrl ? value : null; } catch { return null; }
  });
  const [preferences, setPreferences] = useState(() => {
    let saved: Record<string, unknown> = {};
    try { saved = JSON.parse(localStorage.getItem(`ai-director-music-settings:${projectId}`) ?? "{}") ?? {}; } catch { /* Use defaults. */ }
    const drafts = saved.drafts as Record<string, unknown> | undefined;
    return { mode: modes.includes(saved.mode as MusicMode) ? saved.mode as MusicMode : "instrumental" as MusicMode, drafts: Object.fromEntries(modes.map(mode => [mode, normalizeMusicPreferences(drafts?.[mode] ?? (mode === "instrumental" ? saved : null), mode)])) as Record<MusicMode, Preferences> };
  });
  const { mode } = preferences;
  const { prompt, lyrics, audioPath, ...parameters } = preferences.drafts[mode];
  const { seed, steps } = parameters;
  const updateDraft = (patch: Partial<Preferences>, target = mode) => setPreferences(current => ({ ...current, drafts: { ...current.drafts, [target]: { ...current.drafts[target], ...patch } } }));
  const setPrompt = (prompt: string) => updateDraft({ prompt });
  const setLyrics = (lyrics: string) => updateDraft({ lyrics });
  const setParameters = (parameters: MusicParameters) => updateDraft(parameters);
  const setMode = (mode: MusicMode) => { setError(""); setPreferences(current => ({ ...current, mode })); };
  const restoreDraft = ({ mode, ...draft }: MusicDraft) => { setError(""); setPreferences(current => ({ ...current, mode, drafts: { ...current.drafts, [mode]: { ...current.drafts[mode], ...draft } } })); };
  useEffect(() => { localStorage.setItem(`ai-director-music-settings:${projectId}`, JSON.stringify(preferences)); }, [projectId, preferences]);
  const [task, setTask] = useState<Task | null>(null);
  const [result, setResult] = useState<MusicResult | null>(null);
  const [message, setMessage] = useState(job ? "正在恢复音乐任务…" : "");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [paused, setPaused] = useState(false);
  const [revision, setRevision] = useState(0);
  const [sourceReadyPath, setSourceReadyPath] = useState("");
  const [sourceDuration, setSourceDuration] = useState<number>();
  const [selectingSource, setSelectingSource] = useState(false);
  const submitLock = useRef(false);
  const handlers = useRef({ onResult, onLogFinish }); handlers.current = { onResult, onLogFinish };
  const cancelRequested = useRef(false);
  const busy = submitting || Boolean(job);
  useEffect(() => {
    let disposed = false;
    let player: HTMLAudioElement | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setSourceReadyPath("");
    setSourceDuration(undefined);
    if (mode === "cover" && audioPath) void invoke("prepare_music_source", { path: audioPath }).then(() => {
      if (disposed) return;
      const finish = () => {
        if (disposed) return;
        clearTimeout(timer);
        if (player) { player.onloadedmetadata = null; player.onerror = null; }
        const duration = player?.duration;
        setSourceDuration(duration && Number.isFinite(duration) && duration > 0 ? duration : undefined);
        setSourceReadyPath(audioPath);
      };
      player = new Audio(); player.preload = "metadata";
      player.onloadedmetadata = finish; player.onerror = finish;
      timer = setTimeout(finish, 8000);
      player.src = convertFileSrc(audioPath); player.load();
    }).catch(err => { if (!disposed) setError(String(err)); });
    return () => { disposed = true; clearTimeout(timer); if (player) { player.onloadedmetadata = null; player.onerror = null; player.removeAttribute("src"); player.load(); } };
  }, [mode, audioPath]);
  const selectSource = async () => {
    if (busy || selectingSource) return;
    setSelectingSource(true); setError("");
    try {
      const path = await open({ multiple: false, filters: [{ name: "翻唱原音频", extensions: ["wav", "flac", "mp3", "ogg", "m4a", "opus", "aac"] }] });
      if (typeof path !== "string") return;
      await invoke("prepare_music_source", { path });
      updateDraft({ audioPath: path }, "cover");
    } catch (err) { setError(String(err)); } finally { setSelectingSource(false); }
  };

  useEffect(() => {
    if (!job || !ready) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const clearJob = () => { localStorage.removeItem(storageKey); setJob(null); };
    const poll = async () => {
      try {
        const current = await invoke<Task>("get_local_task", { baseUrl: job.baseUrl, taskId: job.taskId });
        if (disposed) return;
        setTask(current); setMessage(current.message || (current.status === "queued" ? "已加入统一队列，等待其他任务完成…" : "正在生成音乐…"));
        if (current.status === "complete") {
          setMessage("生成完成，正在保存到项目音频素材库…");
          const file = await invoke<Omit<MusicResult, "style" | "name">>("download_local_music", { projectId, baseUrl: job.baseUrl, taskId: job.taskId });
          if (disposed) return;
          const saved = { ...file, style: job.style, name: job.name, requestId: job.logId, mode: job.mode ?? "instrumental" as MusicMode, draft: job.draft };
          await handlers.current.onResult(saved);
          await handlers.current.onLogFinish(job.logId, "success");
          if (disposed) return;
          setResult(saved); setMessage("已保存到素材库的“音频”分类，可在剪辑页拖入时间线。"); clearJob();
        } else if (terminal(current.status)) {
          await handlers.current.onLogFinish(job.logId, "error", current.message || "音乐任务已取消");
          if (disposed) return;
          if (current.status === "error") setError(current.message || "音乐生成失败。");
          clearJob();
        } else { timer = setTimeout(() => void poll(), 2000); }
      } catch (err) {
        if (disposed) return;
        setError(`${String(err)}。任务已保留，可恢复查询，不会重新提交生成。`); setPaused(true);
      }
    };
    setPaused(false); setError(""); void poll();
    return () => { disposed = true; clearTimeout(timer); };
  }, [job, projectId, storageKey, revision, ready]);

  const submit = async () => {
    if (submitLock.current || busy || !ready) return false;
    if (!service?.baseUrl.trim()) { setError("请先配置音频服务商。"); return false; }
    if (mode !== "instrumental" && !lyrics.trim()) { setError("请在主输入框中填写歌词。"); return false; }
    if (mode === "cover" && (!audioPath || sourceReadyPath !== audioPath || selectingSource)) { setError("请先选择可用的翻唱原音频。"); return false; }
    const style = prompt;
    const limits = resolveMusicLimits(parameters, mode, sourceDuration);
    if (!style.trim() || !Number.isFinite(limits.maxDuration) || limits.maxDuration < 1 || limits.maxDuration > 600 || !Number.isInteger(seed) || seed < -1 || seed > 2147483647 || !Number.isInteger(steps) || steps < 1 || steps > 100 || !Number.isInteger(limits.maxAbcTokens) || limits.maxAbcTokens < 1 || limits.maxAbcTokens > 20000) {
      setError("请填写音乐提示词及范围内的生成参数。"); return false;
    }
    cancelRequested.current = false;
    submitLock.current = true; setSubmitting(true); setError(""); setResult(null); setTask(null); setMessage(mode === "cover" ? "正在上传原音频并提交到统一队列…" : "正在提交到统一队列…");
    let logId: string | undefined;
    try {
      const input = { baseUrl: service.baseUrl, mode, style: style.trim(), lyrics: mode === "instrumental" ? "" : lyrics.trim(), audioPath: mode === "cover" ? audioPath : null, seed, ...limits, steps };
      logId = await onLogStart({ source: musicModeLabels[mode], command: "submit_local_music", provider: service.name, model: service.model, baseUrl: service.baseUrl, request: { command: "submit_local_music", input } });
      await onAccepted({ mode, prompt: style.trim(), lyrics: input.lyrics, audioPath: input.audioPath ?? "" }, logId);
      if (cancelRequested.current) {
        await onLogFinish(logId, "error", "已取消提交"); setMessage("已取消音乐生成。"); return false;
      }
      const current = await invoke<Task>("submit_local_music", { input });
      const next = { taskId: current.task_id, baseUrl: service.baseUrl, style: style.trim(), name: `${musicModeLabels[mode]} · ${style.trim().slice(0, 24)}`, logId, mode, draft: { mode, prompt: style.trim(), lyrics: input.lyrics, audioPath: input.audioPath ?? "" } };
      localStorage.setItem(storageKey, JSON.stringify(next)); setTask(current); setJob(next); updateDraft(mode === "instrumental" ? { prompt: "" } : { lyrics: "" }, mode);
      if (cancelRequested.current) {
        try { await invoke("cancel_local_task", { baseUrl: next.baseUrl, taskId: next.taskId }); }
        catch (err) { setError(`取消未确认：${String(err)}，请重试。`); }
      }
      return true;
    } catch (err) { setError(String(err)); setMessage(""); if (logId) await onLogFinish(logId, "error", String(err)); return false; }
    finally { setSubmitting(false); submitLock.current = false; }
  };
  const cancel = async () => {
    cancelRequested.current = true;
    if (!job) { if (submitLock.current) setMessage("正在停止提交，请等待确认…"); return; }
    if (cancelling || task?.status === "complete") return;
    setCancelling(true); setError("");
    try {
      const current = await invoke<Task>("cancel_local_task", { baseUrl: job.baseUrl, taskId: job.taskId });
      setTask(current); setMessage(current.message || "正在取消，模型加载期间可能需要等待…"); setRevision(value => value + 1);
    } catch (err) { setError(String(err)); } finally { setCancelling(false); }
  };
  return { mode, setMode, prompt, setPrompt, lyrics, setLyrics, audioPath, sourceDuration, selectSource, selectingSource, sourceReady: sourceReadyPath === audioPath && Boolean(audioPath), removeSource: () => updateDraft({ audioPath: "" }), parameters, setParameters, job, task, result, message, error, busy, cancelling, submitting, paused, submit, cancel, resume: () => setRevision(value => value + 1), cloudAudio: cloud ? volc.controls : null, ...(cloud ? { ...volc.state, job: null, task: null } : {}), restoreDraft: (draft: MusicDraft) => draft.mode === "audio" ? volc.state.restoreDraft(draft) : restoreDraft(draft) };
}
export type MusicGeneration = ReturnType<typeof useMusicGeneration>;
