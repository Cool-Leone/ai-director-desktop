import { useEffect, useRef, useState } from "react";
import { learningVideoTimecode } from "./learningVideoTimecode";
import "./editCover.css";

import type { EditCoverDraft, EditCoverImage, EditCoverTarget } from "./editCovers";
export type { EditCoverDraft, EditCoverImage } from "./editCovers";
export type EditCoverService = { id: string; name: string; model: string; configured: boolean; supportsReference: boolean };

export function EditCoverDialog({ services, initial, target, targets, current, sourceName, assets, duration, time, frameRate, onTarget, onImport, onSeek, onCapture, onDraft, onGenerate, onSave, onApply, onClose }: {
  target: EditCoverTarget; targets: EditCoverTarget[]; current?: EditCoverImage; sourceName: string;
  assets: (EditCoverImage & { id: string; name: string })[];
  onTarget: (key: string) => void; onImport: () => Promise<EditCoverImage | undefined>;
  services: EditCoverService[]; initial: EditCoverDraft; duration: number; time: number; frameRate: number;
  onSeek: (time: number) => void; onCapture: () => Promise<EditCoverImage>;
  onDraft: (draft: EditCoverDraft) => void;
  onGenerate: (draft: EditCoverDraft, original: EditCoverImage, useReference: boolean) => Promise<EditCoverImage>;
  onSave: (image: EditCoverImage) => Promise<boolean>; onApply: (image: EditCoverImage, alsoProject: boolean) => Promise<void>; onClose: () => void;
}) {
  const [draft, setDraft] = useState(initial);
  const original = draft.original;
  const [alsoProject, setAlsoProject] = useState(false);
  const [view, setView] = useState<"current" | "original" | "generated">(initial.view === "generated" && initial.generated ? "generated" : initial.view === "original" && initial.original ? "original" : current ? "current" : initial.original ? "original" : "original");
  const [useReference, setUseReference] = useState(initial.useReference ?? true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const dialog = useRef<HTMLDivElement>(null);
  const running = useRef(false);
  const service = services.find(item => item.id === draft.serviceId);
  const reference = original ?? current;
  const image = view === "current" ? current : view === "original" ? original : draft.generated;
  const update = (next: EditCoverDraft) => { setDraft(next); onDraft(next); };
  const selectView = (next: typeof view) => { setView(next); update({ ...draft, view: next }); };
  const selectOriginal = (image: EditCoverImage) => { update({ ...draft, original: image, view: "original" }); setView("original"); };
  const capture = async () => {
    setError(""); setNotice("");
    try { selectOriginal(await onCapture()); }
    catch (reason) { setError(String(reason)); }
  };
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    dialog.current?.focus();
    if (!initial.original && !current && duration > 0) {
      running.current = true; setBusy("正在截取画面…");
      void capture().finally(() => { running.current = false; setBusy(""); });
    }
    return () => previous?.focus();
  }, []);
  const run = async (label: string, action: () => Promise<void>) => {
    if (running.current) return;
    running.current = true; setBusy(label); setError(""); setNotice("");
    try { await action(); } catch (reason) { setError(String(reason)); }
    finally { running.current = false; setBusy(""); }
  };
  return <div className="edit-cover-backdrop" onMouseDown={event => { if (event.target === event.currentTarget && !busy) onClose(); }}>
    <div ref={dialog} tabIndex={-1} className="edit-cover-dialog" role="dialog" aria-modal="true" aria-labelledby="edit-cover-title" onKeyDown={event => {
      event.stopPropagation();
      if (event.key === "Escape") { event.preventDefault(); if (!busy) onClose(); }
      if (event.key === "Tab") {
        const items = [...event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), select:not(:disabled), input:not(:disabled), textarea:not(:disabled)')];
        if (event.shiftKey && (document.activeElement === items[0] || document.activeElement === dialog.current)) { event.preventDefault(); items[items.length - 1]?.focus(); }
        else if (!event.shiftKey && document.activeElement === items[items.length - 1]) { event.preventDefault(); items[0]?.focus(); }
      }
    }}>
      <header><div><span>成片整理</span><h2 id="edit-cover-title">封面管理</h2></div>
        <div className="edit-cover-targets" role="group" aria-label="封面归属">
          <button type="button" disabled={!!busy} aria-pressed={target.scope === "project"} onClick={() => onTarget("project")}>项目封面</button>
          {(["chapter", "timeline"] as const).map(scope => { const options = targets.filter(item => item.scope === scope); return <label key={scope} className={target.scope === scope ? "active" : ""}><select aria-label={scope === "chapter" ? "章节封面" : "时间线封面"} disabled={!!busy || !options.length} value={target.scope === scope ? target.key : ""} onChange={event => onTarget(event.target.value)}><option value="" disabled>{scope === "chapter" ? "章节封面" : "时间线封面"}{!options.length ? "（暂无）" : ""}</option>{options.map(item => <option key={item.key} value={item.key}>{item.name}</option>)}</select></label>; })}
        </div><button type="button" className="edit-cover-close" aria-label="关闭封面窗口" disabled={!!busy} onClick={onClose}>×</button></header>
      <div className="edit-cover-context"><strong>封面归属：{target.name}</strong><span>截取来源：{sourceName} · 当前剪辑画面</span></div>
      <div className="edit-cover-body">
        <section className="edit-cover-preview" aria-label="封面预览">
          <div className="edit-cover-preview-tools"><div role="group" aria-label="切换封面"><button type="button" disabled={!current || !!busy} aria-pressed={view === "current"} onClick={() => selectView("current")}>已用封面</button><button type="button" disabled={!original || !!busy} aria-pressed={view === "original"} onClick={() => selectView("original")}>原封面</button><button type="button" disabled={!draft.generated || !!busy} aria-pressed={view === "generated"} onClick={() => selectView("generated")}>新封面</button></div><button type="button" className="outline-action" disabled={!!busy || duration <= 0} onClick={() => void run("正在截取画面…", capture)}>重新截取</button></div>
          <div className="edit-cover-image">{image ? <img src={image.url} alt={view === "current" ? "已用封面预览" : view === "original" ? "原封面预览" : "新封面预览"} /> : <span>{busy || "截取、导入或选择图片作为封面"}</span>}</div>
          <div className="edit-cover-inputs"><button type="button" className="outline-action" disabled={!!busy} onClick={() => void run("正在导入图片…", async () => { const imported = await onImport(); if (imported) selectOriginal(imported); })}>导入图片</button><select aria-label="从素材库选择封面" value="" disabled={!!busy || !assets.length} onChange={event => { const asset = assets.find(item => item.id === event.target.value); if (asset) selectOriginal(asset); }}><option value="">从素材库选择{!assets.length ? "（暂无图片）" : ""}</option>{assets.map(asset => <option key={asset.id} value={asset.id}>{asset.name}</option>)}</select></div>
          {image?.sourceLabel && <p className="edit-cover-source" title={`图片来源：${image.sourceLabel}`}>图片来源：{image.sourceLabel}</p>}
          <label className="edit-cover-position"><span>截取位置 <output>{learningVideoTimecode(time, frameRate)} / {learningVideoTimecode(duration, frameRate)}</output></span><input aria-label="封面截取位置" type="range" min={0} max={Math.max(0, duration - .05)} step={.04} value={Math.min(time, Math.max(0, duration - .05))} disabled={!!busy} onChange={event => onSeek(Number(event.target.value))} /></label>
          <p className="edit-cover-capture-hint">调整位置后重新截取，保留文字与画面效果，仅更新当前归属的候选封面。</p>
        </section>
        <section className="edit-cover-config" aria-label="封面生成设置">
          <div className="edit-cover-generation-tools">
          <label>图片供应商<select aria-label="封面图片供应商" value={draft.serviceId} disabled={!!busy} onChange={event => { const next = services.find(item => item.id === event.target.value); update({ ...draft, serviceId: event.target.value, model: next?.model ?? "" }); }}>{!services.length && <option value="">暂无图片供应商</option>}{services.map(item => <option key={item.id} value={item.id} disabled={!item.configured}>{item.name}{!item.configured ? " · 未配置" : item.supportsReference ? " · 支持参考图" : " · 文字生图"}</option>)}</select></label>
          <button type="button" className="primary-button edit-cover-generate" disabled={!!busy || (useReference && !!service?.supportsReference && !reference) || !service?.configured || !draft.prompt.trim()} onClick={() => void run("正在生成封面…", async () => { const generated = await onGenerate(draft, reference ?? { url: "" }, useReference && !!service?.supportsReference); update({ ...draft, generated, view: "generated" }); setView("generated"); setNotice("新封面已生成，可切换对比后设为封面。"); })}>{busy === "正在生成封面…" ? busy : draft.generated ? "重新生成图片" : "生成图片"}</button>
          </div>
          <p className="edit-cover-model" title={`使用供应商配置的模型：${draft.model || "未配置"}`}>模型：<output aria-label="封面图片模型">{draft.model || "未配置"}</output></p>
          <label className="edit-cover-reference"><input type="checkbox" checked={useReference && !!service?.supportsReference} disabled={!!busy || !service?.supportsReference} onChange={event => { setUseReference(event.target.checked); update({ ...draft, useReference: event.target.checked }); }} />以原封面作为参考图</label>
          {!service?.supportsReference && <p>当前供应商使用提示词生成图片。</p>}
          <label className="edit-cover-prompt">封面提示词<textarea aria-label="封面提示词" rows={6} disabled={!!busy} value={draft.prompt} maxLength={12000} onChange={event => update({ ...draft, prompt: event.target.value })} placeholder="描述主体、构图、光影和需要出现在封面上的文字…" /></label>
        </section>
      </div>
      <div className="edit-cover-feedback" aria-live="polite">{error ? <p role="alert" className="form-error">{error}</p> : <p role="status">{busy || notice || `选择满意的图片，保存为${target.name}。`}</p>}</div>
      <footer><div className="edit-cover-apply-options">{target.scope !== "project" && <label><input type="checkbox" checked={alsoProject} disabled={!!busy} onChange={event => setAlsoProject(event.target.checked)} />同时设为项目封面</label>}<span>封面独立保存，可随对应视频导出。</span></div><div><button type="button" className="cancel-button" disabled={!!busy} onClick={onClose}>取消</button><button type="button" className="outline-action" disabled={!!busy || !image} onClick={() => void run("正在保存图片…", async () => { if (await onSave(image!)) setNotice("图片已保存。"); })}>保存图片</button><button type="button" className="primary-button" disabled={!!busy || !image} onClick={() => void run("正在设置封面…", async () => { await onApply(image!, alsoProject); setNotice(`已设为${target.name}${alsoProject && target.scope !== "project" ? "，并更新项目封面" : ""}。`); })}>设为{target.name}</button></div></footer>
    </div>
  </div>;
}
