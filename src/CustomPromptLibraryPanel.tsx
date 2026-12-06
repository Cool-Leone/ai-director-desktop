import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import { customPromptPackageFormat, hasDuplicateCustomPromptName, importCustomPromptLibrary, importCustomPromptPackage, maxCustomPromptBytes, removeCustomPromptCategory, renameCustomPromptCategory, serializeCustomPromptLibrary, serializeCustomPromptPackage, type CustomPrompt, type CustomPromptLibrary as Library } from "./customPromptLibrary";
import { createCustomPromptCategoryFolder, customPromptRoot, deleteCustomPromptFile, openCustomPromptFolder, planCustomPromptSync, removeCustomPromptCategoryFolder, writeCustomPromptFile } from "./customPromptFiles";
import "./customPromptLibrary.css";

function LibraryDialog({ title, onClose, children, wide = false }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLElement>("input, textarea, button")?.focus();
    const keydown = (event: KeyboardEvent) => {
      const dialogs = document.querySelectorAll(".custom-prompt-dialog");
      if (dialogs[dialogs.length - 1] !== ref.current) return;
      if (event.key === "Escape") { event.preventDefault(); event.stopImmediatePropagation(); closeRef.current(); }
      if (event.key === "Tab") {
        const nodes = [...(ref.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), textarea, select, [tabindex="0"]') ?? [])].filter(node => node.offsetParent !== null);
        const first = nodes[0], last = nodes[nodes.length - 1];
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    };
    document.addEventListener("keydown", keydown, true);
    return () => { document.removeEventListener("keydown", keydown, true); previous?.focus(); };
  }, []);
  return createPortal(<div className="custom-prompt-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <section ref={ref} className={`custom-prompt-dialog ${wide ? "wide" : ""}`} role="dialog" aria-modal="true" aria-label={title}>
      <header><h2>{title}</h2><button type="button" className="icon-button" aria-label={`关闭${title}`} onClick={onClose}>×</button></header>{children}
    </section>
  </div>, document.body);
}

async function coverFromFile(file: File): Promise<string> {
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) throw Error("封面支持 JPG、PNG、WebP 图片。");
  if (file.size > 20 * 1024 * 1024) throw Error("封面图片不能超过 20 MB。");
  const url = URL.createObjectURL(file);
  try {
    const image = new Image(); image.src = url; await image.decode();
    const scale = Math.min(1, 480 / Math.max(image.width, image.height));
    const canvas = document.createElement("canvas"); canvas.width = Math.max(1, Math.round(image.width * scale)); canvas.height = Math.max(1, Math.round(image.height * scale));
    const context = canvas.getContext("2d"); if (!context) throw Error("无法处理封面图片。");
    context.fillStyle = "#ffffff"; context.fillRect(0, 0, canvas.width, canvas.height); context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.78);
  } finally { URL.revokeObjectURL(url); }
}

export function CustomPromptLibrary({ library, onChange, onSelect, selectLabel = "填入前置词" }: { selectLabel?: string; library: Library; onChange?: (library: Library) => void; onSelect?: (prompt: CustomPrompt) => void }) {
  const [category, setCategory] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState<CustomPrompt | null>(null);
  const [preview, setPreview] = useState<CustomPrompt | null>(null);
  const [categoryDraft, setCategoryDraft] = useState<{ original: string; name: string } | null>(null);
  const [deleting, setDeleting] = useState<CustomPrompt | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const legacyInput = useRef<HTMLInputElement>(null);
  const coverInput = useRef<HTMLInputElement>(null);
  const textInput = useRef<HTMLInputElement>(null);
  const [draggingText, setDraggingText] = useState(false);
  const native = Boolean((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__);
  const [rootPath, setRootPath] = useState("");
  useEffect(() => { if (native) void customPromptRoot().then(setRootPath).catch(() => undefined); }, [native]);
  const report = (error: unknown) => setError(error instanceof Error ? error.message : String(error));
  const change = (next: Library) => {
    const plan = planCustomPromptSync(library, next);
    serializeCustomPromptLibrary(plan.next);
    onChange?.(plan.next);
    setError(""); setNotice("");
    if (!native) return;
    void (async () => {
      try {
        for (const file of plan.deletes) await deleteCustomPromptFile(file);
        for (const input of plan.writes) await writeCustomPromptFile(input);
      } catch (error) { report(error); }
    })();
  };
  const duplicateName = editing ? hasDuplicateCustomPromptName(library.prompts, editing.name, editing.id) : false;
  const visible = library.prompts.filter(prompt => (category === null || prompt.category === category) && `${prompt.name}\n${prompt.content}`.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()));
  const importPackage = async (manifest: string, files: { path: string; content: string; cover?: string }[]) => {
    const next = await importCustomPromptPackage(manifest, files, library);
    change(next);
    setNotice("已从资产包导入 " + (next.prompts.length - library.prompts.length) + " 条提示词，已保存。");
  };
  const browserDirectoryPicker = (window as unknown as { showDirectoryPicker?: (options?: { mode?: string }) => Promise<any> }).showDirectoryPicker;
  const readBrowserPackageFile = async (directory: any, path: string) => {
    const parts = path.split("/");
    let folder = directory;
    for (const part of parts.slice(0, -1)) folder = await folder.getDirectoryHandle(part);
    return folder.getFileHandle(parts[parts.length - 1]);
  };
  const create = () => { setError(""); setEditing({ id: crypto.randomUUID(), name: "", category: category ?? "", content: "", cover: "" }); };
  const savePrompt = () => {
    if (!editing || !editing.name.trim() || !editing.content.trim() || hasDuplicateCustomPromptName(library.prompts, editing.name, editing.id)) return;
    try {
      const next = { ...editing, name: editing.name.trim() };
      change({ ...library, prompts: library.prompts.some(prompt => prompt.id === next.id) ? library.prompts.map(prompt => prompt.id === next.id ? next : prompt) : [...library.prompts, next] });
      setEditing(null); setNotice("提示词已保存。");
    } catch (error) { report(error); }
  };
  const importText = async (files: FileList | File[]) => {
    setError("");
    if (files.length !== 1 || !/\.txt$/i.test(files[0].name)) { setError("请选择一个 TXT 文件。"); return; }
    const file = files[0];
    if (file.size > 480000) { setError("TXT 文件过大，正文最多支持 120000 个字符。"); return; }
    setBusy(true);
    try {
      let content: string;
      try { content = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer()); }
      catch { throw Error("无法读取 TXT 文件，请确保文件使用 UTF-8 编码。"); }
      if (content.length > 120000) throw Error("TXT 正文超过 120000 个字符，无法导入。");
      if (editing?.content && !window.confirm("正文已有内容，是否替换为 TXT 文件内容？")) return;
      setEditing(current => current ? { ...current, name: current.name.trim() ? current.name : file.name.replace(/\.txt$/i, "").slice(0, 60), content } : current);
    } catch (error) { report(error); } finally { setBusy(false); }
  };
  const exportText = async (prompt: CustomPrompt) => {
    setError(""); setBusy(true);
    try {
      const filename = (prompt.name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").trim().replace(/[. ]+$/g, "") || "提示词") + ".txt";
      if (native) {
        let path = await save({ title: "导出提示词正文", defaultPath: filename, filters: [{ name: "文本文件", extensions: ["txt"] }] });
        if (!path) return;
        if (!/\.txt$/i.test(path)) path += ".txt";
        await invoke("write_custom_prompt_text", { path, content: prompt.content });
      } else {
        const url = URL.createObjectURL(new Blob([prompt.content], { type: "text/plain;charset=utf-8" }));
        const link = document.createElement("a"); link.href = url; link.download = filename;
        document.body.appendChild(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
      setNotice("已导出提示词正文为 TXT。分类和封面不包含在 TXT 中。");
    } catch (error) { report(error); } finally { setBusy(false); }
  };
  const importFile = async () => {
    setError("");
    if (!native) {
      if (!browserDirectoryPicker) { legacyInput.current?.click(); return; }
      setBusy(true);
      try {
        const directory = await browserDirectoryPicker({ mode: "read" });
        const manifestFile = await (await directory.getFileHandle("manifest.json")).getFile();
        const manifest = await manifestFile.text();
        const parsed = JSON.parse(manifest);
        if (parsed?.format !== customPromptPackageFormat || !Array.isArray(parsed.prompts)) throw Error("请选择有效的自定义提示词资产包文件夹。");
        const files = [];
        for (const item of parsed.prompts) {
          const prompt = await (await readBrowserPackageFile(directory, item.promptFile)).getFile();
          const cover = item.previewFile ? await (await readBrowserPackageFile(directory, item.previewFile)).getFile() : undefined;
          files.push({ path: item.promptFile, content: await prompt.text(), ...(cover ? { cover: await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onerror = () => reject(Error("无法读取封面文件。")); reader.onload = () => resolve(String(reader.result)); reader.readAsDataURL(cover); }) } : {}) });
        }
        await importPackage(manifest, files);
      } catch (error) { if (error instanceof Error && error.name !== "AbortError") report(error); }
      finally { setBusy(false); }
      return;
    }
    setBusy(true);
    try {
      const path = await open({ multiple: false, directory: true });
      if (typeof path === "string") {
        const pack = await invoke<{ manifest: string; files: { path: string; content: string; cover?: string }[] }>("read_custom_prompt_package", { rootPath: path });
        await importPackage(pack.manifest, pack.files);
      }
    }
    catch (error) { report(error); } finally { setBusy(false); }
  };
  const exportFile = async () => {
    setError(""); setBusy(true);
    try {
      const selected = { ...library, prompts: visible };
      const pack = await serializeCustomPromptPackage(selected, visible);
      if (native) {
        const parentPath = await open({ multiple: false, directory: true });
        if (typeof parentPath !== "string") return;
        const path = await invoke<string>("export_custom_prompt_package", { parentPath, manifest: pack.manifest, files: pack.files });
        setNotice("已导出当前筛选的 " + visible.length + " 条提示词：" + path);
        return;
      }
      if (!browserDirectoryPicker) {
        const content = serializeCustomPromptLibrary(selected);
        const url = URL.createObjectURL(new Blob([content], { type: "application/json;charset=utf-8" }));
        const link = document.createElement("a"); link.href = url; link.download = "自定义提示词库.json";
        document.body.appendChild(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
        setNotice("当前浏览器不支持选择文件夹，已导出兼容 JSON；桌面应用可导出完整资产包。");
        return;
      }
      const directory = await browserDirectoryPicker({ mode: "readwrite" });
      try {
        await directory.getDirectoryHandle("自定义提示词库");
        throw Error("所选父文件夹中已存在“自定义提示词库”目录，请更换位置或移走现有目录。");
      } catch (error) {
        if (error instanceof Error && error.message.includes("已存在“自定义提示词库”目录")) throw error;
        if (!(error instanceof DOMException && error.name === "NotFoundError")) throw error;
      }
      const root = await directory.getDirectoryHandle("自定义提示词库", { create: true });
      const write = async (path: string, bytes: Uint8Array) => {
        const parts = path.split("/");
        let folder = root;
        for (const part of parts.slice(0, -1)) folder = await folder.getDirectoryHandle(part, { create: true });
        const handle = await folder.getFileHandle(parts[parts.length - 1], { create: true });
        const writable = await handle.createWritable(); await writable.write(bytes); await writable.close();
      };
      await write("manifest.json", new TextEncoder().encode(pack.manifest));
      await write("README.txt", new TextEncoder().encode("自定义提示词资产包\n\nmanifest.json 是资产清单。提示词正文使用 UTF-8 编码。文件校验值为 SHA-256。\n"));
      const manifest = JSON.parse(pack.manifest);
      for (const entry of manifest.categories) await root.getDirectoryHandle(entry.folder, { create: true });
      for (const file of pack.files) {
        await write(file.path, new TextEncoder().encode(file.content));
        if (file.cover) {
          const encoded = file.cover.split(",")[1] ?? "";
          const bytes = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
          if (!file.previewPath) throw Error("封面文件路径缺失。");
          await write(file.previewPath, bytes);
        }
      }
      setNotice(`已导出当前筛选的 ${visible.length} 条提示词。`);
    } catch (error) { report(error); } finally { setBusy(false); }
  };
  const saveCategory = async () => {
    if (!categoryDraft) return;
    const original = categoryDraft.original;
    const name = categoryDraft.name.trim();
    try {
      renameCustomPromptCategory(library, name, name); // validates name and duplicates
      // Files are the source of truth: an empty category must exist as a folder,
      // otherwise the next scan drops it again.
      if (native) await createCustomPromptCategoryFolder(name);
      if (original) {
        if (name !== original) {
          change(renameCustomPromptCategory(library, original, name));
          if (native) await removeCustomPromptCategoryFolder(original);
          if (category === original) setCategory(name);
        }
      } else {
        change({ ...library, categories: [...library.categories, name] });
        setCategory(name);
      }
      setCategoryDraft(null); setNotice("分类已保存。");
    } catch (error) { report(error); }
  };
  return <div className="custom-prompt-library">
    <div className="custom-prompt-categories" role="group" aria-label="自定义提示词分类"><span>分类</span>{[null, "", ...library.categories].map(name => <button type="button" key={name ?? "all"} className={category === name ? "active" : ""} aria-pressed={category === name} onClick={() => setCategory(name)}>{name === null ? "全部" : name || "未分类"}<small>{library.prompts.filter(prompt => name === null || prompt.category === name).length}</small></button>)}{onChange && <><button type="button" onClick={() => { setError(""); setCategoryDraft({ original: "", name: "" }); }}>＋ 新建分类</button><button type="button" disabled={!library.categories.length} onClick={() => { setError(""); const name = category || library.categories[0]; setCategoryDraft({ original: name, name }); }}>管理分类</button></>}</div>
    <div className="custom-prompt-toolbar"><input type="search" aria-label="搜索自定义提示词" placeholder="搜索名称或正文…" value={search} onChange={event => setSearch(event.target.value)} />{onChange && <div><button type="button" className="cancel-button" disabled={busy} onClick={() => void importFile()}>导入</button><button type="button" className="cancel-button" title="导出当前分类和搜索结果，包含封面" disabled={busy || !visible.length} onClick={() => void exportFile()}>导出</button><button type="button" className="primary-button" onClick={create}>＋ 新建提示词</button></div>}</div>
    {native && <p className="custom-prompt-files-hint">提示词以文件夹中的 .txt 与同名封面图片为准，外部修改会自动同步，界面修改自动保存。<button type="button" className="outline-action" onClick={() => void openCustomPromptFolder().catch(report)}>打开提示词文件夹</button>{rootPath && <span className="custom-prompt-root-path" title={rootPath}>{rootPath}</span>}</p>}
    {notice && <p className="custom-prompt-notice" role="status">{notice}</p>}{error && <p className="form-error" role="alert">{error}</p>}
    <div className="custom-prompt-grid">{visible.map(prompt => <article className="custom-prompt-card" key={prompt.id}>
      <button type="button" className="custom-prompt-card-open" onClick={() => { setError(""); setNotice(""); setPreview(prompt); }} aria-label={`查看${prompt.name}`}><div className={`custom-prompt-cover ${prompt.cover ? "" : "text-cover"}`}>{prompt.cover ? <img src={prompt.cover} alt="" loading="lazy" /> : <><span>提示词</span><p>{prompt.content}</p></>}</div><div className="custom-prompt-card-caption"><strong title={prompt.name}>{prompt.name}</strong><small>{prompt.category || "未分类"}</small></div></button>
      {onChange && <div className="custom-prompt-card-actions"><button type="button" aria-label={`编辑${prompt.name}`} title="编辑" onClick={() => { setError(""); setEditing({ ...prompt }); }}>✎</button><button type="button" aria-label={`删除${prompt.name}`} title="删除" onClick={() => setDeleting(prompt)}>×</button></div>}
    </article>)}</div>
    {!visible.length && <div className="custom-prompt-empty"><strong>{library.prompts.length ? "没有符合条件的提示词" : "还没有自定义提示词"}</strong><p>{library.prompts.length ? "试试其他分类或搜索词。" : onChange ? "新建提示词，收藏常用风格、设定和创作规则。" : "先到设置 → 自定义提示词中新建并保存。"}</p>{onChange && !library.prompts.length && <button type="button" className="outline-action" onClick={create}>＋ 新建提示词</button>}</div>}
    <input ref={legacyInput} type="file" accept=".json,application/json" hidden onChange={async event => { const file = event.target.files?.[0]; event.target.value = ""; if (!file) return; setBusy(true); try { if (file.size > maxCustomPromptBytes) throw Error("提示词文件不能超过 3 MB。"); const text = await file.text(); const next = importCustomPromptLibrary(text, library); change(next); setNotice("已导入 " + (next.prompts.length - library.prompts.length) + " 条旧版提示词，已保存。"); } catch (error) { report(error); } finally { setBusy(false); } }} />
    {editing && <LibraryDialog title="编辑自定义提示词" onClose={() => { if (!busy) setEditing(null); }}><div className="custom-prompt-form"><label>名称<input autoFocus value={editing.name} maxLength={60} onChange={event => setEditing({ ...editing, name: event.target.value })} placeholder="例如：国创 3D 电影风格" aria-invalid={duplicateName} aria-describedby={duplicateName ? "custom-prompt-name-error" : undefined} /></label>{duplicateName && <p id="custom-prompt-name-error" className="form-error" role="alert">提示词名称已存在，请使用其他名称。</p>}<label>分类<select aria-label="分类" value={editing.category} onChange={event => setEditing({ ...editing, category: event.target.value })}><option value="">未分类</option>{library.categories.map(name => <option key={name}>{name}</option>)}</select></label><div className="custom-prompt-cover-field"><span>封面（可选）</span>{editing.cover && <img src={editing.cover} alt="封面预览" />}<button type="button" className="outline-action" disabled={busy} onClick={() => coverInput.current?.click()}>{busy ? "处理图片中…" : "上传封面"}</button>{editing.cover && <button type="button" className="outline-action" disabled={busy} onClick={() => setEditing({ ...editing, cover: "" })}>移除封面</button>}<input ref={coverInput} hidden type="file" accept="image/jpeg,image/png,image/webp" onChange={async event => { const file = event.target.files?.[0]; event.target.value = ""; if (!file) return; setBusy(true); try { const cover = await coverFromFile(file); setEditing(current => current ? { ...current, cover } : current); } catch (error) { report(error); } finally { setBusy(false); } }} /></div><div className="custom-prompt-text-heading"><label htmlFor="custom-prompt-text">提示词正文</label><button type="button" className="outline-action" disabled={busy} onClick={() => textInput.current?.click()}>选择 TXT 文件</button><input ref={textInput} hidden type="file" accept=".txt,text/plain" onChange={event => { const files = event.target.files; if (files?.length) void importText(Array.from(files)); event.target.value = ""; }} /></div><div className={`custom-prompt-text-drop${draggingText ? " is-dragging" : ""}`} onDragOver={event => { if (event.dataTransfer.types.includes("Files")) { event.preventDefault(); event.dataTransfer.dropEffect = "copy"; setDraggingText(true); } }} onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDraggingText(false); }} onDrop={event => { if (!event.dataTransfer.files.length) return; event.preventDefault(); setDraggingText(false); if (!busy) void importText(Array.from(event.dataTransfer.files)); }}><textarea id="custom-prompt-text" rows={10} maxLength={120000} value={editing.content} onChange={event => setEditing({ ...editing, content: event.target.value })} placeholder="填写提示词，或将 UTF-8 TXT 文件拖到这里…" /></div><p className="custom-prompt-text-hint">可拖入或选择 UTF-8 TXT 文件；导入后可继续编辑。</p>{error && <p className="form-error" role="alert">{error}</p>}</div><footer><button type="button" className="cancel-button" disabled={busy} onClick={() => setEditing(null)}>取消</button><button type="button" className="primary-button" disabled={busy || duplicateName || !editing.name.trim() || !editing.content.trim()} onClick={savePrompt}>保存提示词</button></footer></LibraryDialog>}
    {preview && <LibraryDialog title={preview.name} onClose={() => setPreview(null)}><div className="custom-prompt-preview">{preview.cover && <img src={preview.cover} alt={preview.name} />}<span>{preview.category || "未分类"}</span><pre>{preview.content}</pre>{notice && <p role="status">{notice}</p>}{error && <p role="alert" className="form-error">{error}</p>}</div><footer>{onChange && <button type="button" className="cancel-button" onClick={() => { setEditing({ ...preview }); setPreview(null); }}>编辑</button>}<button type="button" className="cancel-button" disabled={busy} onClick={() => void exportText(preview)}>导出正文为 TXT</button><button type="button" className="cancel-button" onClick={async () => { try { await navigator.clipboard.writeText(preview.content); setNotice("已复制提示词"); } catch { setError("复制失败，请选择正文后手动复制。"); } }}>复制提示词</button>{onSelect && <button type="button" className="primary-button" onClick={() => onSelect(preview)}>{selectLabel}</button>}</footer></LibraryDialog>}
    {categoryDraft && <LibraryDialog title="管理提示词分类" onClose={() => { setCategoryDraft(null); setError(""); }}><div className="custom-prompt-form"><label>选择分类<select aria-label="选择分类" value={categoryDraft.original} onChange={event => setCategoryDraft({ original: event.target.value, name: event.target.value })}><option value="">＋ 新建分类</option>{library.categories.map(name => <option key={name}>{name}</option>)}</select></label><label>分类名称<input value={categoryDraft.name} maxLength={30} onChange={event => setCategoryDraft({ ...categoryDraft, name: event.target.value })} /></label><p className="custom-prompt-notice">删除分类后，其中的提示词会移到“未分类”。</p>{error && <p role="alert" className="form-error">{error}</p>}</div><footer>{categoryDraft.original && <button type="button" className="cancel-button custom-prompt-delete" onClick={() => { try { change(removeCustomPromptCategory(library, categoryDraft.original)); void removeCustomPromptCategoryFolder(categoryDraft.original).catch(report); if (category === categoryDraft.original) setCategory(""); setCategoryDraft(null); setNotice("分类已删除。"); } catch (error) { report(error); } }}>删除分类</button>}<button type="button" className="cancel-button" onClick={() => setCategoryDraft(null)}>取消</button><button type="button" className="primary-button" disabled={!categoryDraft.name.trim()} onClick={saveCategory}>保存分类</button></footer></LibraryDialog>}
    {deleting && <LibraryDialog title="删除自定义提示词" onClose={() => { setDeleting(null); setError(""); }}><div className="custom-prompt-form"><p>删除“{deleting.name}”？已填入项目的前置词会继续保留。</p>{error && <p role="alert" className="form-error">{error}</p>}</div><footer><button type="button" className="cancel-button" onClick={() => setDeleting(null)}>取消</button><button type="button" className="primary-button" onClick={() => { try { change({ ...library, prompts: library.prompts.filter(prompt => prompt.id !== deleting.id) }); setDeleting(null); setNotice("提示词已删除。"); } catch (error) { report(error); } }}>删除</button></footer></LibraryDialog>}
  </div>;
}

export function CustomPromptPicker({ library, targetLabel, onSelect, onClose, title, selectLabel }: { title?: string; selectLabel?: string; library: Library; targetLabel: string; onSelect: (prompt: CustomPrompt) => void; onClose: () => void }) {
  return <LibraryDialog title={title ?? `选择${targetLabel}预设`} wide onClose={onClose}><CustomPromptLibrary library={library} onSelect={onSelect} selectLabel={selectLabel} /></LibraryDialog>;
}
