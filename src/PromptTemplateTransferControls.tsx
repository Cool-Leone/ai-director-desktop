import React, { useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import { importPromptTemplates, maxPromptFileBytes, serializePromptTemplates, type TransferPromptTemplate } from "./promptTemplateTransfer";
import { promptScopeLabel } from "./promptScopes.ts";

export function PromptTemplateTransfer({ templates, currentScopeIds, onImport }: {
  templates: TransferPromptTemplate[]; currentScopeIds: readonly string[]; onImport: (templates: TransferPromptTemplate[]) => void;
}) {
  const [exportOpen, setExportOpen] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const custom = templates.filter(template => !template.builtIn);
  const native = Boolean((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__);
  const reportError = (value: unknown) => { setError(true); setNotice(String(value instanceof Error ? value.message : value)); };
  const importText = (text: string) => {
    const imported = importPromptTemplates(text, templates);
    onImport(imported);
    setError(false);
    setNotice(`已导入 ${imported.length} 个模板到当前创作类型，均未启用；点击应用或保存后生效。`);
  };
  const importFile = async () => {
    setNotice("");
    if (!native) { fileInput.current?.click(); return; }
    setBusy(true);
    try {
      const path = await open({ multiple: false, directory: false, filters: [{ name: "提示词模板", extensions: ["json"] }] });
      if (typeof path === "string") importText(await invoke<string>("read_prompt_template_file", { path }));
    } catch (error) { reportError(error); }
    finally { setBusy(false); }
  };
  const exportFile = async () => {
    setBusy(true);
    setNotice("");
    try {
      const content = serializePromptTemplates(templates, selectedIds);
      if (native) {
        const path = await save({ defaultPath: "自定义提示词模板.json", filters: [{ name: "提示词模板", extensions: ["json"] }] });
        if (!path) return;
        await invoke("write_prompt_template_file", { path, content });
      } else {
        const url = URL.createObjectURL(new Blob([content], { type: "application/json;charset=utf-8" }));
        const link = document.createElement("a");
        link.href = url; link.download = "自定义提示词模板.json";
        document.body.appendChild(link); link.click(); link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
      setExportOpen(false); setError(false); setNotice(`已导出 ${selectedIds.length} 个自定义模板。`);
    } catch (error) { reportError(error); }
    finally { setBusy(false); }
  };
  return <>
    <div className="prompt-transfer-controls">
      {notice && <span className={`prompt-transfer-notice ${error ? "error" : ""}`} role={error ? "alert" : "status"} title={notice}>{notice}</span>}
      <button type="button" className="cancel-button" disabled={busy} onClick={() => void importFile()}>导入模板</button>
      <button type="button" className="cancel-button" disabled={busy || !custom.length} title={!custom.length ? "请先新建自定义模板" : "选择要导出的自定义模板"} onClick={() => {
        setNotice(""); setSelectedIds(custom.filter(template => currentScopeIds.includes(template.scopeId ?? template.id)).map(template => template.id)); setExportOpen(true);
      }}>导出模板</button>
      <input ref={fileInput} type="file" accept=".json,application/json" hidden onChange={async event => {
        const file = event.target.files?.[0]; event.target.value = "";
        if (!file) return;
        setBusy(true);
        try { if (file.size > maxPromptFileBytes) throw new Error("模板文件不能超过 5 MB。"); importText(await file.text()); }
        catch (error) { reportError(error); } finally { setBusy(false); }
      }} />
    </div>
    {exportOpen && <div className="prompt-template-dialog-backdrop" onMouseDown={event => { if (event.target === event.currentTarget && !busy) setExportOpen(false); }}>
      <section className="prompt-template-dialog prompt-export-dialog" role="dialog" aria-modal="true" aria-labelledby="prompt-export-title">
        <div className="modal-heading"><h2 id="prompt-export-title">导出自定义模板</h2><button type="button" className="icon-button modal-close" aria-label="关闭导出模板" disabled={busy} onClick={() => setExportOpen(false)}>×</button></div>
        <p className="prompt-template-help">默认勾选当前创作类型的自定义模板，可选择其他类型或全部导出。</p>
        <div className="prompt-export-selection"><button type="button" className="outline-action" disabled={busy} onClick={() => setSelectedIds(custom.map(template => template.id))}>全选</button><button type="button" className="outline-action" disabled={busy} onClick={() => setSelectedIds([])}>取消全选</button><span>已选 {selectedIds.length} / {custom.length}</span></div>
        <div className="prompt-export-list">{custom.map(template => <label key={template.id}><input type="checkbox" checked={selectedIds.includes(template.id)} disabled={busy} onChange={event => setSelectedIds(current => event.target.checked ? [...current, template.id] : current.filter(id => id !== template.id))} /><strong>{template.name}</strong><small>{promptScopeLabel(template.scopeId ?? template.id)}</small></label>)}</div>
        {notice && error && <p className="form-error" role="alert">{notice}</p>}
        <div className="modal-actions"><button type="button" className="cancel-button" disabled={busy} onClick={() => setExportOpen(false)}>取消</button><button type="button" className="primary-button create-button" disabled={busy || !selectedIds.length} onClick={() => void exportFile()}>{busy ? "导出中…" : "导出"}</button></div>
      </section>
    </div>}
  </>;
}
