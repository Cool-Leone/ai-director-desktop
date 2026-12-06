import { useEffect, useMemo, useRef, useState } from "react";
import type { SubtitleEngine, SubtitleOptions } from "./editSubtitles";
import "./editSubtitles.css";

const languageLabels: Record<string, string> = { auto: "自动（支持中英及方言；其他语种请指定）", zh: "中文普通话", en: "English", ja: "日本語", ko: "한국어", fr: "Français", de: "Deutsch", es: "Español", ru: "Русский", ar: "العربية", pt: "Português", id: "Bahasa Indonesia", fil: "Filipino", ms: "Bahasa Melayu", th: "ไทย", it: "Italiano", vi: "Tiếng Việt", bn: "বাংলা", el: "Ελληνικά", nl: "Nederlands", tr: "Türkçe", pl: "Polski", ro: "Română", ne: "नेपाली", uk: "Українська", yue: "粤语" };

export function EditSubtitleDialog({ busy, message, error, hasSubtitles, onGenerate, onCancel, onClose }: {
  busy: boolean; message: string; error: string; hasSubtitles: boolean;
  onGenerate: (options: SubtitleOptions) => void; onCancel: () => void; onClose: () => void;
}) {
  const [options, setOptions] = useState<SubtitleOptions>(() => ({ engine: "local", model: "medium", language: "zh", replace: true }));
  const dialog = useRef<HTMLFormElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    dialog.current?.querySelector<HTMLElement>("select")?.focus();
    return () => previous?.focus();
  }, []);
  const engine: SubtitleEngine = "local";
  const cloudMissing = false;
  const submitLabel = useMemo(() => busy ? "处理中…" : "开始生成", [busy]);
  return <div className="edit-subtitle-backdrop" onMouseDown={event => { if (event.target === event.currentTarget && !busy) onClose(); }}>
    <form ref={dialog} className="edit-subtitle-dialog" role="dialog" aria-modal="true" aria-label="生成字幕" onSubmit={event => { event.preventDefault(); if (!busy && !cloudMissing) onGenerate(options); }} onKeyDown={event => {
      event.stopPropagation();
      if (event.key === "Escape" && !busy) onClose();
      if (event.key === "Tab") {
        const items = [...event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), select:not(:disabled), input:not(:disabled)')];
        if (event.shiftKey && document.activeElement === items[0]) { event.preventDefault(); items[items.length - 1]?.focus(); }
        else if (!event.shiftKey && document.activeElement === items[items.length - 1]) { event.preventDefault(); items[0]?.focus(); }
      }
    }}>
      <header><h2>生成字幕</h2><button type="button" aria-label="关闭字幕窗口" disabled={busy} onClick={onClose}>×</button></header>
      <p>识别当前时间线完整预览的声音，按语音时间创建可编辑的文字片段。</p>
      <label>识别引擎<select disabled value={engine}><option value="local">本地 faster-whisper（离线，无需密钥）</option></select></label>
      <label>识别语言<select disabled={busy} value={options.language} onChange={e => setOptions({ ...options, language: e.target.value })}>
        {Object.entries(languageLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
      <label>识别模型<select disabled={busy} value={options.model} onChange={e => setOptions({ ...options, model: e.target.value as SubtitleOptions["model"] })}><option value="small">快速 · small（约 486 MB）</option><option value="medium">平衡 · medium（约 1.53 GB）</option><option value="large-v3">高质量 · large-v3（约 3.09 GB）</option></select></label>
      <label>生成方式<select disabled={busy || !hasSubtitles} value={options.replace ? "replace" : "new"} onChange={e => setOptions({ ...options, replace: e.target.value === "replace" })}><option value="replace">{hasSubtitles ? "替换先前自动生成的字幕" : "新建字幕轨道"}</option><option value="new">保留原字幕，新建轨道</option></select></label>
      <p className="edit-subtitle-help">本地识别使用 NVIDIA GPU，无需 API 密钥；GPU 不可用时不会回退到 CPU。未下载的模型首次使用需联网下载。中文字幕统一使用简体，其他语言保留原文。</p>
      {message && <p role="status">{message}</p>}{error && <p role="alert" className="form-error">{error}</p>}
      <footer><button type="button" className="cancel-button" onClick={busy ? onCancel : onClose}>{busy ? "取消识别" : "关闭"}</button><button type="submit" className="primary-button" disabled={busy || cloudMissing}>{submitLabel}</button></footer>
    </form>
  </div>;
}
