import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { languageRequestConfig } from "./ReplyLengthSetting";
import { musicModeLabels, type MusicGeneration } from "./MusicGenerator";
import type { AiRequestLogStart } from "./requestLogs";
import { musicLyricsInstruction } from "./musicWritingPrompts";

type LanguageService = { id: string; name: string; baseUrl: string; apiKey: string; model: string; localUnified?: boolean; maxTokens?: number };
type Target = "style" | "lyrics";
export type MusicWritingLogProps = {
  onLogStart: (entry: AiRequestLogStart) => Promise<string>;
  onLogFinish: (id: string, status: "success" | "error", error?: string) => Promise<void>;
};

export function MusicWritingAssistant({ music, service, configured, disabled, onLogStart, onLogFinish, onConfigure }: MusicWritingLogProps & {
  music: MusicGeneration; service?: LanguageService; configured: boolean; disabled: boolean; onConfigure: () => void;
}) {
  const [target, setTarget] = useState<Target | null>(null);
  const [requirements, setRequirements] = useState("");
  const [preview, setPreview] = useState("");
  const [original, setOriginal] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const request = useRef<{ id: string; cancelled: boolean; started: boolean } | null>(null);
  const dialog = useRef<HTMLElement>(null);
  const launchButton = useRef<HTMLButtonElement | null>(null);
  const cancelRequest = () => {
    const current = request.current;
    if (!current) return;
    current.cancelled = true;
    request.current = null;
    if (current.started) void invoke("stop_local_chat", { requestId: current.id }).catch(() => undefined);
  };
  useEffect(() => () => cancelRequest(), []);
  useEffect(() => { cancelRequest(); setTarget(null); setBusy(false); }, [music.mode, service?.id]);
  const close = () => { cancelRequest(); setBusy(false); setTarget(null); launchButton.current?.focus(); };
  useEffect(() => {
    if (!target) return;
    dialog.current?.querySelector<HTMLTextAreaElement>("textarea:not([readonly])")?.focus();
    const keydown = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); }
      if (event.key !== "Tab") return;
      const elements = Array.from(dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled),textarea:not(:disabled),[tabindex="0"]') ?? []);
      const first = elements[0], last = elements[elements.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    };
    document.addEventListener("keydown", keydown, true);
    return () => document.removeEventListener("keydown", keydown, true);
  }, [target]);
  const open = (next: Target, button: HTMLButtonElement) => {
    launchButton.current = button; setOriginal(next === "style" ? music.prompt : music.lyrics);
    setTarget(next); setRequirements(""); setPreview(""); setError("");
  };
  const generate = async () => {
    if (request.current || !target || disabled || !service || !configured) return;
    const style = music.prompt.trim(), lyrics = music.lyrics.trim();
    const hasLyrics = lyrics.replace(/\[[^\]]*\]/g, "").trim().length > 0;
    if (!style && !hasLyrics && !requirements.trim()) { setError("请先填写音乐风格、歌词或创作要求。"); return; }
    const current = { id: crypto.randomUUID(), cancelled: false, started: false };
    request.current = current; setBusy(true); setError(""); setPreview("");
    setOriginal(target === "style" ? music.prompt : music.lyrics);
    const instruction = target === "style"
      ? `你是音乐制作人。将用户的音乐风格润色为可直接用于音乐生成的提示词；风格为空时，根据歌词和创作要求构思。保留用户指定的风格、情绪、乐器和人声要求，补充节奏、配器与编曲层次，避免矛盾。${music.mode === "instrumental" ? "这是纯音乐，必须无人声、无演唱，不要创作歌词。" : "描述合适的人声，但不要改写或输出歌词。"}只返回一段音乐风格提示词，不要说明、标题、Markdown或引号。`
      : musicLyricsInstruction(music.mode, hasLyrics);
    const defaultRequirement = target === "style" ? "按现有内容润色音乐风格。"
      : music.mode === "cover" && hasLyrics ? "按现有歌词润色，保留原曲结构与行数，使用 YuE2 基础标签。"
      : "按 YuE2 标准结构创作或补全整首歌曲，包含前奏、两段主歌、多次完整副歌、桥段和尾奏。";
    const input = { requestId: current.id, config: languageRequestConfig({ baseUrl: service.baseUrl, apiKey: service.apiKey, model: service.model }, service), messages: [
      { role: "system", content: instruction },
      { role: "user", content: `创作模式：${musicModeLabels[music.mode]}\n音乐风格：\n${style || "（未填写）"}\n歌词：\n${lyrics || "（未填写）"}\n创作要求：\n${requirements.trim() || defaultRequirement}` },
    ] };
    let logId: string | undefined;
    try {
      logId = await onLogStart({ source: target === "style" ? "音乐风格 AI 润色" : "音乐 AI 写词", command: "chat_music_assistant", provider: service.name, model: service.model, baseUrl: service.baseUrl, request: { command: "chat_music_assistant", input } });
      if (current.cancelled) { await onLogFinish(logId, "error", "已停止生成"); return; }
      current.started = true;
      const result = await invoke<string>("chat_music_assistant", { input });
      if (current.cancelled) { await onLogFinish(logId, "error", "已停止生成"); return; }
      if (!result.trim()) throw new Error("语言供应商未返回有效内容，请重试。");
      await onLogFinish(logId, "success");
      if (!current.cancelled) setPreview(result.trim());
    } catch (err) {
      if (!current.cancelled) setError(String(err));
      if (logId) await onLogFinish(logId, "error", current.cancelled ? "已停止生成" : String(err)).catch(() => undefined);
    } finally {
      if (request.current === current) { request.current = null; setBusy(false); }
    }
  };
  const changed = target !== null && (target === "style" ? music.prompt : music.lyrics) !== original;
  const action = (next: Target, label: string) => <button type="button" className="music-writing-action" disabled={disabled} title={`使用语言供应商：${service?.name ?? "未选择"}`} onClick={event => open(next, event.currentTarget)}>{label}</button>;
  return <>
    <div className="music-style-input">
      <div className="music-writing-heading"><span>{music.mode === "instrumental" ? "音乐描述" : "音乐风格"}</span>{action("style", "AI 润色")}</div>
      {music.mode !== "instrumental" && <textarea aria-label="音乐风格" rows={2} value={music.prompt} disabled={disabled} placeholder={music.mode === "cover" ? "目标风格，如：原声吉他、温暖女声、舒缓节奏…" : "如：流行、温暖女声、钢琴与弦乐…"} onChange={event => music.setPrompt(event.target.value)} />}
    </div>
    {music.mode !== "instrumental" && <div className="music-writing-heading music-lyrics-heading"><span>歌词</span>{action("lyrics", "AI 写词")}</div>}
    {target && createPortal(<div className="music-writing-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) close(); }}>
      <section ref={dialog} className="music-writing-dialog" role="dialog" aria-modal="true" aria-labelledby="music-writing-title">
        <header><h3 id="music-writing-title">{target === "style" ? "音乐风格 · AI 润色" : "歌词 · AI 写词"}</h3><button type="button" aria-label="关闭音乐写作助手" onClick={close}>×</button></header>
        <p className="music-writing-provider">语言供应商：{service?.name ?? "未选择"}</p>
        {!configured && <p role="alert">请先配置当前语言供应商。<button type="button" onClick={() => { close(); onConfigure(); }}>配置 Agent API</button></p>}
        {music.mode === "cover" && target === "lyrics" && <p>改词可能影响与原曲的对齐，建议保留分段和每行长度。</p>}
        {target === "lyrics" && <p>{music.mode === "cover" && music.lyrics.replace(/\[[^\]]*\]/g, "").trim() ? "按 YuE2 基础标签润色，优先保留原曲结构。" : "默认按 YuE2 完整结构写词：前奏 → 主歌1 → 预副歌 → 副歌1 → 主歌2 → 预副歌 → 副歌2 → 桥段 → 副歌3 → 尾奏。纯器乐段不写歌词。"}</p>}
        <label>创作要求（可选）<textarea aria-label="音乐 AI 创作要求" value={requirements} disabled={busy} placeholder={target === "style" ? "例如：保留钢琴，增加温柔、治愈的氛围…" : "例如：写一首关于少年成长的中文歌曲，副歌表达希望…"} onChange={event => setRequirements(event.target.value)} /></label>
        <details><summary>查看原文</summary><pre>{original || "（尚未填写）"}</pre></details>
        <label>结果预览<textarea className="music-writing-preview" aria-label="音乐 AI 结果预览" value={preview} disabled={busy} placeholder={busy ? "正在生成，请稍候…" : "生成后可在这里预览、修改，再点击采用。"} onChange={event => setPreview(event.target.value)} /></label>
        {error && <p role="alert">{error}</p>}
        {changed && <p role="status">原文已修改，请重新生成后再采用。</p>}
        <footer><button type="button" onClick={close}>取消</button>{busy ? <button type="button" onClick={() => { cancelRequest(); setBusy(false); setError("已停止生成。"); }}>停止生成</button> : <button type="button" disabled={disabled || !configured} onClick={() => void generate()}>{preview ? "重新生成" : "生成预览"}</button>}<button type="button" className="primary-button" disabled={busy || disabled || changed || !preview.trim()} onClick={() => { if (target === "style") music.setPrompt(preview.trim()); else music.setLyrics(preview.trim()); close(); }}>采用</button></footer>
      </section>
    </div>, document.body)}
  </>;
}
