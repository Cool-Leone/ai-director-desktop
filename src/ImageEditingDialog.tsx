import React, { useEffect, useRef, useState } from "react";
import { appendImageOperation, drawImageOperation, imageLayers, nextImageLabelNumber, renderImageEdits, type ImageEditDocument, type ImageLayer, type ImageOperation, type Point } from "./imageEditing";
import "./imageEditing.css";
import { TemporalMediaEditor } from "./TemporalMediaEditor";
import type { MediaEditDocument } from "./mediaEditing";
import { isEditableLibraryAsset } from "./editedAssets";

export type EditableImage = { previewOriginal?: boolean; id: string; name: string; url: string; thumbnailUrl?: string; kind?: "image" | "video" | "audio"; category?: "character" | "scene" | "prop" | "other" | "audio" | "video"; mediaEdit?: MediaEditDocument; source?: string; prompt?: string; imageEdit?: ImageEditDocument };
type Reference = { id: string; name: string; dataUrl: string };
export type ImageChatDock = { element: HTMLElement; openImage: (image: EditableImage, mode?: "preview" | "edit") => boolean; openImageInCenter: (image: EditableImage) => Promise<void>; replaceImage: (image: EditableImage) => Promise<void>; attachSnapshot: (token: string) => Promise<void> };
type Props = {
  initial: EditableImage; images: EditableImage[];
  canvasEditor?: boolean;
  previewImageIds?: string[];
  loadImage: (image: EditableImage) => Promise<string>;
  saveEdit: (source: EditableImage, document: ImageEditDocument, dataUrl: string) => Promise<void>;
  onChatDock: (dock: ImageChatDock | null) => void;
  onSelectionChange: (image: EditableImage) => void;
  onAttachReference: (reference: Reference) => Promise<void>;
  onAttachAsset?: (asset: EditableImage) => Promise<void>;
  saveMediaEdit?: (source: EditableImage, document: MediaEditDocument) => Promise<EditableImage>;
  onSavePrompt?: (image: EditableImage, prompt: string) => Promise<void>;
  onRegenerate?: (image: EditableImage, prompt: string, options?: { referenceDataUrl?: string }) => Promise<EditableImage | void>;
  resolveMediaSource?: (source: EditableImage) => Promise<string>;
  readWaveform?: (source: EditableImage) => Promise<number[]>;
  saveScreenshot?: (name: string, dataUrl: string) => Promise<void>;
  setCurrent: (image: EditableImage) => Promise<void>;
  download: (image: EditableImage) => Promise<void>; onClose: () => void;
  importImages?: () => Promise<void>;
};
const tools = [["move", "移动"], ["brush", "画笔"], ["text", "文字"], ["label", "标签"], ["arrow", "箭头"], ["rectangle", "矩形"], ["ellipse", "圆形"], ["crop", "裁切"]] as const;
type ExitAction = { kind: "close" } | { kind: "select"; image: EditableImage };
const canvasSnapshot = (canvas: HTMLCanvasElement) => new Promise<string>((resolve, reject) => {
  canvas.toBlob(blob => {
    if (!blob) { reject(new Error("无法编码图片")); return; }
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error("无法读取图片快照"));
    reader.readAsDataURL(blob);
  }, "image/png");
});

export function ImageEditingDialog(props: Props) {
  const [maximized, setMaximized] = useState(false);
  const [selected, setSelected] = useState(props.initial);
  const libraryImages = props.images.filter(isEditableLibraryAsset);
  const canEdit = Boolean(props.canvasEditor) || libraryImages.some(image => image.id === selected.id);
  const previewImages = (props.previewImageIds ?? []).map(id => props.images.find(image => image.id === id)).filter((image): image is EditableImage => Boolean(image));
  const previewIndex = previewImages.findIndex(image => image.id === selected.id);
  const isImage = !selected.kind || selected.kind === "image";
  const [mediaBusy, setMediaBusy] = useState(false), [mediaFailed, setMediaFailed] = useState(false), [displayedMedia, setDisplayedMedia] = useState(props.initial);
  const mediaGuard = useRef({ busy: false, failed: false });
  const freshDocument = (image: EditableImage): ImageEditDocument => !image.previewOriginal && image.imageEdit?.copyId === image.id ? image.imageEdit : { sourceId: image.id, copyId: `image-edit-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`, operations: [], cursor: 0 };
  const [document, setDocument] = useState(() => freshDocument(props.initial));
  const docRef = useRef(document), imageRef = useRef<HTMLImageElement | null>(null), canvasRef = useRef<HTMLCanvasElement>(null);
  const replacementImages = useRef(new Map<string, HTMLImageElement>()), replacementBusy = useRef(false), selectionGeneration = useRef(0);
  const sourceRef = useRef(selected);
  const [loaded, setLoaded] = useState(false), [status, setStatus] = useState(""), [error, setError] = useState("");
  const [promptDraft, setPromptDraft] = useState(props.initial.prompt ?? "");
  const [promptCopied, setPromptCopied] = useState(false), [promptCopyError, setPromptCopyError] = useState("");
  const [promptSaving, setPromptSaving] = useState(false), [regenerating, setRegenerating] = useState(false), [sendImage, setSendImage] = useState(false);
  const promptSavingRef = useRef(false);
  const promptDirty = promptDraft !== (selected.prompt ?? "");
  useEffect(() => { setPromptDraft(selected.prompt ?? ""); setPromptCopied(false); setPromptCopyError(""); }, [selected.id, selected.prompt]);
  const savePrompt = async () => {
    if (!promptDirty || !propsRef.current.onSavePrompt || promptSavingRef.current) return;
    promptSavingRef.current = true; setPromptSaving(true);
    try {
      const next = promptDraft;
      await propsRef.current.onSavePrompt(selected, next);
      setSelected(current => ({ ...current, prompt: next }));
      setStatus("提示词已保存");
    } catch (reason) { setError(`提示词保存失败：${String(reason)}`); }
    finally { promptSavingRef.current = false; setPromptSaving(false); }
  };
  const copyPrompt = async () => {
    const text = promptDraft;
    if (!text) return;
    try { await navigator.clipboard.writeText(text); setPromptCopied(true); setPromptCopyError(""); }
    catch { setPromptCopyError("复制失败，请手动选择提示词文本。"); }
  };
  const regenerate = async () => {
    if (!promptDraft.trim() || !propsRef.current.onRegenerate || regenerating) return;
    setRegenerating(true); setError(""); setStatus("");
    try {
      if (promptDirty) await savePrompt();
      const referenceDataUrl = sendImage && loaded && canvasRef.current ? canvasRef.current.toDataURL("image/png") : undefined;
      const next = await propsRef.current.onRegenerate({ ...selected, prompt: promptDraft }, promptDraft.trim(), referenceDataUrl ? { referenceDataUrl } : undefined);
      if (next && next.id !== selected.id) performExit({ kind: "select", image: next });
      setStatus("已重新生成，新版本已加入素材库");
    } catch (reason) { setError(`重新生成失败：${String(reason)}`); setStatus(""); }
    finally { setRegenerating(false); }
  };
  const [tool, setTool] = useState<string>("move"), [color, setColor] = useState("#ef4444"), [fillColor, setFillColor] = useState("");
  const [strokeWidth, setStrokeWidth] = useState(10), [annotationSize, setAnnotationSize] = useState(100);
  const isAnnotationTool = tool === "text" || tool === "label";
  const width = isAnnotationTool ? annotationSize : strokeWidth;
  const [textDraft, setTextDraft] = useState<{ point: Point; text: string; color: string; size: number; target?: number; original?: string } | null>(null);
  const textDraftRef = useRef(textDraft); textDraftRef.current = textDraft;
  const [selectedLayerId, setSelectedLayerId] = useState<number | null>(null);
  const layers = imageLayers(document.operations.slice(0, document.cursor));
  const selectedLayer = layers.find(layer => layer.id === selectedLayerId);
  const [labelStyle, setLabelStyle] = useState<"outline" | "filled">("outline");
  const [toolPopover, setToolPopover] = useState<"label" | "more" | null>(null);
  const toolBarRef = useRef<HTMLFieldSetElement>(null);
  useEffect(() => {
    if (!toolPopover) return;
    const dismiss = (event: PointerEvent) => { if (!toolBarRef.current?.contains(event.target as Node)) setToolPopover(null); };
    window.document.addEventListener("pointerdown", dismiss);
    return () => window.document.removeEventListener("pointerdown", dismiss);
  }, [toolPopover]);
  const [zoom, setZoom] = useState(1), [offset, setOffset] = useState({ x: 0, y: 0 });
  const [crop, setCrop] = useState<{ start: Point; end: Point } | null>(null);
  const previewRef = useRef<HTMLCanvasElement>(null), previewFrame = useRef<number | null>(null), draftRef = useRef<ImageOperation | null>(null);
  const drag = useRef<{ points: Point[]; start: Point; client: Point; offset: Point; layer?: ImageLayer; previewing?: boolean; end?: Point } | null>(null);
  const [attaching, setAttaching] = useState(false);
  const draggedSnapshot = useRef<{ token: string; name: string; data: Promise<string> } | null>(null);
  const [canvasSize, setCanvasSize] = useState({ width: 1, height: 1 });
  const stageRef = useRef<HTMLDivElement>(null);
  const [stageSize, setStageSize] = useState({ width: 1, height: 1 });
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    if (canEdit && isImage) stage.setAttribute("data-image-editor-drop-target", "");
    else stage.removeAttribute("data-image-editor-drop-target");
  }, [canEdit, isImage]);
  useEffect(() => {
    if (!stageRef.current) return;
    const observer = new ResizeObserver(([entry]) => setStageSize({ width: entry.contentRect.width, height: entry.contentRect.height }));
    observer.observe(stageRef.current); return () => observer.disconnect();
  }, [isImage]);
  const canvasFit = Math.max(.001, Math.min(1, stageSize.width / canvasSize.width, stageSize.height / canvasSize.height));
  const chatHostRef = useRef<HTMLDivElement>(null);
  const propsRef = useRef(props); propsRef.current = props;
  const clearPreview = () => {
    if (previewFrame.current !== null) cancelAnimationFrame(previewFrame.current);
    previewFrame.current = null; draftRef.current = null;
    const canvas = previewRef.current; if (canvas) canvas.getContext("2d")!.clearRect(0, 0, canvas.width, canvas.height);
  };
  useEffect(() => () => { if (previewFrame.current !== null) cancelAnimationFrame(previewFrame.current); }, []);
  const paint = (doc = docRef.current) => {
    if (!imageRef.current || !canvasRef.current) return;
    const result = renderImageEdits(imageRef.current, doc.operations.slice(0, doc.cursor), replacementImages.current);
    const canvas = canvasRef.current; canvas.width = result.width; canvas.height = result.height;
    canvas.getContext("2d")!.drawImage(result, 0, 0);
    if (previewRef.current) { previewRef.current.width = result.width; previewRef.current.height = result.height; }
    setCanvasSize(current => current.width === result.width && current.height === result.height ? current : { width: result.width, height: result.height });
  };
  useEffect(() => {
    let cancelled = false; selectionGeneration.current++; setTextDraft(null); setLoaded(false); setError(""); setZoom(1); setOffset({ x: 0, y: 0 }); setCrop(null); setSelectedLayerId(null); clearPreview(); imageRef.current = null;
    if (selected.kind && selected.kind !== "image") return () => { cancelled = true; };
    const stored = selected.previewOriginal ? selected : propsRef.current.images.find(image => image.id === selected.id) ?? selected;
    const doc = freshDocument(stored); docRef.current = doc; setDocument(doc);
    const source = propsRef.current.images.find(image => image.id === doc.sourceId) ?? stored; sourceRef.current = source;
    const load = (asset: EditableImage) => propsRef.current.loadImage(asset).then(dataUrl => new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image(); image.onload = () => resolve(image); image.onerror = () => reject(new Error("无法读取图片")); image.src = dataUrl;
    }));
    void Promise.all([load(source), ...doc.operations.filter((operation): operation is Extract<ImageOperation, { kind: "replace" }> => operation.kind === "replace").map(async operation => {
      if (replacementImages.current.has(operation.sourceId)) return;
      const asset = propsRef.current.images.find(item => item.id === operation.sourceId);
      if (!asset) throw new Error("替换图片已不存在，无法恢复编辑历史。");
      replacementImages.current.set(operation.sourceId, await load(asset));
    })]).then(([image]) => { if (cancelled) return; imageRef.current = image; setLoaded(true); paint(doc); }).catch(reason => { if (!cancelled) setError(String(reason)); });
    return () => { cancelled = true; };
  }, [selected]);
  const changeDocument = (next: ImageEditDocument) => {
    docRef.current = next; setDocument(next); paint(next); setCrop(null);
    setStatus(""); setError("");
  };
  useEffect(() => {
    const historyKey = (event: KeyboardEvent) => {
      const key = event.key.toLowerCase();
      if (!canEdit || !isImage || !loaded || drag.current || replacementBusy.current || event.defaultPrevented || event.isComposing || !event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || (key !== "z" && key !== "y")) return;
      const target = event.target;
      if (target instanceof HTMLElement && (target.closest("input, textarea, select, [contenteditable]:not([contenteditable='false'])") || target.closest(".image-workbench-shared-chat"))) return;
      if (window.document.querySelector(".settings-modal-backdrop, .image-preview-backdrop, .ai-provider-popover, .ai-generation-settings-popover")) return;
      event.preventDefault(); event.stopImmediatePropagation();
      const current = docRef.current;
      if (key === "z" && current.cursor) changeDocument({ ...current, cursor: current.cursor - 1 });
      if (key === "y" && current.cursor < current.operations.length) changeDocument({ ...current, cursor: current.cursor + 1 });
    };
    window.addEventListener("keydown", historyKey, true);
    return () => window.removeEventListener("keydown", historyKey, true);
  }, [canEdit, isImage, loaded]);
  const commit = (operation: ImageOperation) => {
    if ("color" in operation) setSelectedLayerId(docRef.current.cursor);
    changeDocument(appendImageOperation(docRef.current, operation));
  };
  const replaceImage = async (asset: EditableImage) => {
    if (replacementBusy.current || !imageRef.current || drag.current) throw new Error("当前操作尚未完成，请稍后重试。");
    replacementBusy.current = true;
    const generation = selectionGeneration.current;
    try {
      const dataUrl = await propsRef.current.loadImage(asset);
      const image = await new Promise<HTMLImageElement>((resolve, reject) => {
        const next = new Image(); next.onload = () => resolve(next); next.onerror = () => reject(new Error("无法读取替换图片。")); next.src = dataUrl;
      });
      if (selectionGeneration.current !== generation) throw new Error("编辑状态已改变，请重新拖入图片。");
      replacementImages.current.set(asset.id, image);
      commit({ kind: "replace", sourceId: asset.id });
      setZoom(1); setOffset({ x: 0, y: 0 });
    } finally { replacementBusy.current = false; }
  };
  const replaceImageRef = useRef(replaceImage); replaceImageRef.current = replaceImage;
  const performExit = (action: ExitAction) => {
    if (action.kind === "close") { propsRef.current.onClose(); return; }
    mediaGuard.current = { busy: false, failed: false }; setSelected(action.image); setDisplayedMedia(action.image); setStatus(""); setError(""); setMediaBusy(false); setMediaFailed(false);
  };
  const requestExit = (action: ExitAction) => {
    if (attaching || mediaGuard.current.busy || mediaGuard.current.failed || drag.current) { setError("当前操作尚未完成，请处理后再继续。"); return false; }
    if (action.kind === "select" && action.image.id === selected.id && !action.image.previewOriginal) return true;
    performExit(action); return true;
  };
  const close = () => requestExit({ kind: "close" });
  const closeRef = useRef(close); closeRef.current = () => { if (textDraftRef.current) { textDraftRef.current = null; setTextDraft(null); paint(); return false; } if (toolPopover) { setToolPopover(null); return false; } return close(); };
  useEffect(() => { const key = (event: KeyboardEvent) => { if (event.key === "Escape") { if (window.document.querySelector(".settings-modal-backdrop, .image-preview-backdrop, .ai-provider-popover, .ai-generation-settings-popover")) return; event.stopImmediatePropagation(); closeRef.current(); } }; window.addEventListener("keydown", key, true); return () => window.removeEventListener("keydown", key, true); }, []);
  const select = (image: EditableImage) => requestExit({ kind: "select", image });
  const point = (event: React.PointerEvent<HTMLCanvasElement>): Point => {
    const rect = event.currentTarget.getBoundingClientRect(); return { x: Math.max(0, Math.min(event.currentTarget.width, (event.clientX - rect.left) * event.currentTarget.width / rect.width)), y: Math.max(0, Math.min(event.currentTarget.height, (event.clientY - rect.top) * event.currentTarget.height / rect.height)) };
  };
  const finishText = () => {
    const draft = textDraftRef.current;
    if (!draft) return;
    textDraftRef.current = null; setTextDraft(null); paint();
    const value = draft.text.trim();
    if (!value) return;
    if (draft.target !== undefined) {
      if (value !== draft.original) commit({ kind: "layerChange", target: draft.target, text: value });
    } else commit({ kind: "text", point: draft.point, text: value, color: draft.color, size: draft.size });
  };
  const editTextAt = (position: Point) => {
    const ctx = canvasRef.current?.getContext("2d");
    if (!ctx) return false;
    const layer = [...imageLayers(docRef.current.operations.slice(0, docRef.current.cursor))].reverse().find(item => {
      if (!item.visible || item.operation.kind !== "text") return false;
      const op = item.operation;
      ctx.font = `${op.size}px "AI Director Sans", sans-serif`;
      const x = op.point.x + item.dx, y = op.point.y + item.dy;
      return position.x >= x && position.x <= x + ctx.measureText(op.text).width && position.y >= y && position.y <= y + op.size * 1.2;
    });
    if (!layer || layer.operation.kind !== "text") return false;
    const op = layer.operation;
    const draft = { point: { x: op.point.x + layer.dx, y: op.point.y + layer.dy }, text: op.text, original: op.text, color: op.color, size: op.size, target: layer.id };
    textDraftRef.current = draft; setTextDraft(draft); setSelectedLayerId(layer.id);
    paint(appendImageOperation(docRef.current, { kind: "layerChange", target: layer.id, visible: false }));
    return true;
  };
  const down = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!loaded || event.button !== 0) return;
    if (canEdit && ((["brush", "arrow", "text", "label"].includes(tool) && !color) || (["rectangle", "ellipse"].includes(tool) && !color && !fillColor))) { setError("当前颜色均为无颜色，请先选择可见的颜色。"); return; }
    const start = point(event);
    if (canEdit && tool === "text") { event.preventDefault(); if (!editTextAt(start)) { const draft = { point: start, text: "", color, size: width }; textDraftRef.current = draft; setTextDraft(draft); } return; }
    event.currentTarget.setPointerCapture(event.pointerId);
    if (canEdit && tool === "label") { commit({ kind: "label", point: start, number: nextImageLabelNumber(docRef.current), style: labelStyle, color, size: width }); return; }
    drag.current = { points: [start], start, client: { x: event.clientX, y: event.clientY }, offset, layer: canEdit && tool === "move" && selectedLayer?.visible ? selectedLayer : undefined };
  };
  const move = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const current = drag.current; if (!current) return;
    if (tool === "move" || !canEdit) {
      if (!current.layer) { setOffset({ x: current.offset.x + event.clientX - current.client.x, y: current.offset.y + event.clientY - current.client.y }); return; }
      current.end = point(event);
      if (!current.previewing) {
        if (current.end.x === current.start.x && current.end.y === current.start.y) return;
        current.previewing = true;
        paint(appendImageOperation(docRef.current, { kind: "layerChange", target: current.layer.id, visible: false }));
      }
      if (previewFrame.current === null) previewFrame.current = requestAnimationFrame(() => {
        previewFrame.current = null;
        const canvas = previewRef.current, layer = current.layer, end = current.end;
        if (!canvas || !layer || !end || drag.current !== current) return;
        const ctx = canvas.getContext("2d")!;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.save(); ctx.globalAlpha = layer.opacity; ctx.translate(layer.dx + end.x - current.start.x, layer.dy + end.y - current.start.y);
        drawImageOperation(ctx, layer.operation); ctx.restore();
      });
      return;
    }
    const end = point(event);
    if (tool === "crop") { setCrop({ start: current.start, end }); return; }
    if (tool === "brush") current.points.push(end); else current.points = [current.start, end];
    draftRef.current = { kind: tool as "brush", points: current.points, color, fillColor, width };
    if (previewFrame.current === null) previewFrame.current = requestAnimationFrame(() => {
      previewFrame.current = null;
      const canvas = previewRef.current, draft = draftRef.current;
      if (!canvas || !draft) return;
      const ctx = canvas.getContext("2d")!; ctx.clearRect(0, 0, canvas.width, canvas.height); drawImageOperation(ctx, draft);
    });
  };
  const up = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const current = drag.current; drag.current = null;
    if (!current || !canEdit || tool === "text" || tool === "label") return;
    if (tool === "move") { if (current.layer) { const end = point(event), dx = end.x - current.start.x, dy = end.y - current.start.y; clearPreview(); if (dx || dy) commit({ kind: "layerChange", target: current.layer.id, dx, dy }); else if (current.previewing) paint(); } return; }
    if (tool === "crop") { setCrop({ start: current.start, end: point(event) }); return; }
    const points = tool === "brush" ? [...current.points, point(event)] : [current.start, point(event)];
    clearPreview(); commit({ kind: tool as "brush", points, color, fillColor, width });
  };
  const selectRef = useRef((image: EditableImage) => requestExit({ kind: "select", image })); selectRef.current = image => requestExit({ kind: "select", image });
  const openImageInCenterRef = useRef(async (image: EditableImage) => { if (canEdit && isImage) await replaceImage(image); else selectRef.current(image); });
  openImageInCenterRef.current = async image => { if (canEdit && isImage) await replaceImage(image); else selectRef.current(image); };
  useEffect(() => {
    if (chatHostRef.current) propsRef.current.onChatDock({ element: chatHostRef.current, openImage: image => selectRef.current(image), openImageInCenter: image => openImageInCenterRef.current(image), replaceImage: image => replaceImageRef.current(image), attachSnapshot: token => attachSnapshotRef.current(token) });
    return () => propsRef.current.onChatDock(null);
  }, []);
  useEffect(() => { propsRef.current.onSelectionChange(selected); }, [selected]);
  const attach = async (image?: EditableImage, snapshot?: Promise<string>, snapshotName?: string) => {
    setAttaching(true);
    try {
      const preflight: { error?: string } = {};
      window.document.dispatchEvent(new CustomEvent("ai-director-attachment-preflight", { detail: preflight }));
      if (preflight.error) throw new Error(preflight.error);
      const reusable = image ?? (!snapshot ? (propsRef.current.images.find(item => item.id === docRef.current.copyId) ?? (docRef.current.cursor === 0 ? sourceRef.current : undefined)) : undefined);
      if (reusable && propsRef.current.onAttachAsset) { await propsRef.current.onAttachAsset(reusable); return; }
      if (reusable?.kind && reusable.kind !== "image") throw new Error("素材附件不可用。");
      const dataUrl = snapshot ? await snapshot : reusable ? await propsRef.current.loadImage(reusable) : canvasRef.current ? await canvasSnapshot(canvasRef.current) : undefined;
      if (!dataUrl) throw new Error("图片尚未加载");
      await propsRef.current.onAttachReference({ id: `ref-${Date.now()}-${Math.random()}`, name: snapshotName ?? image?.name ?? `${selected.name} · 编辑快照`, dataUrl });
    } catch (reason) { setError(String(reason)); } finally { setAttaching(false); }
  };
  const attachRef = useRef(attach); attachRef.current = attach;
  const attachSnapshotRef = useRef(async (token: string) => {
    const snapshot = draggedSnapshot.current;
    if (!snapshot || snapshot.token !== token) throw new Error("图片快照已失效，请重新拖拽。");
    draggedSnapshot.current = null;
    await attachRef.current(undefined, snapshot.data, snapshot.name);
  });
  useEffect(() => {
    const host = chatHostRef.current;
    if (!host) return;
    const over = (event: DragEvent) => { if (event.dataTransfer?.types.some(type => type === "application/x-aidy-image" || type === "application/x-aidy-edit")) event.preventDefault(); };
    const drop = (event: DragEvent) => {
      if (event.defaultPrevented) return;
      const snapshot = event.dataTransfer?.getData("application/x-aidy-edit"), id = event.dataTransfer?.getData("application/x-aidy-image");
      if (!snapshot && !id) return;
      event.preventDefault(); event.stopPropagation();
      if (snapshot) void attachSnapshotRef.current(snapshot).catch(reason => setError(String(reason)));
      else { const image = propsRef.current.images.find(item => item.id === id); if (image) void attachRef.current(image); }
    };
    host.addEventListener("dragover", over); host.addEventListener("drop", drop);
    return () => { host.removeEventListener("dragover", over); host.removeEventListener("drop", drop); };
  }, []);
  const cropStyle = crop && canvasRef.current ? { left: `${Math.min(crop.start.x, crop.end.x) / canvasRef.current.width * 100}%`, top: `${Math.min(crop.start.y, crop.end.y) / canvasRef.current.height * 100}%`, width: `${Math.abs(crop.end.x - crop.start.x) / canvasRef.current.width * 100}%`, height: `${Math.abs(crop.end.y - crop.start.y) / canvasRef.current.height * 100}%` } : undefined;
  const compactTools = stageSize.width < 410;
  const selectTool = (value: string) => { setTool(value); setCrop(null); setToolPopover(value === "label" ? (toolPopover === "label" ? null : "label") : null); };
  const actions = <div className="image-edit-actions">
    <button disabled={!loaded} onClick={() => commit({ kind: "rotate" })}>旋转</button><button disabled={!loaded} onClick={() => commit({ kind: "flip" })}>翻转</button><button disabled={!document.cursor} onClick={() => changeDocument({ ...document, cursor: document.cursor - 1 })}>撤销</button><button disabled={document.cursor >= document.operations.length} onClick={() => changeDocument({ ...document, cursor: document.cursor + 1 })}>重做</button><button disabled={!document.cursor} onClick={() => { if (window.confirm("恢复原图会撤销当前全部编辑，原始素材保持不变。是否继续？")) changeDocument({ ...document, cursor: 0 }); }}>恢复原图</button>
    {crop && <button onClick={() => { const x = Math.floor(Math.min(crop.start.x, crop.end.x)), y = Math.floor(Math.min(crop.start.y, crop.end.y)), width = Math.floor(Math.abs(crop.end.x - crop.start.x)), height = Math.floor(Math.abs(crop.end.y - crop.start.y)); if (width > 1 && height > 1) commit({ kind: "crop", x, y, width, height }); }}>应用裁切</button>}
  </div>;
  return <div className="image-workbench-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) close(); }}><section className={`image-workbench ${maximized ? "maximized" : ""}`} role="dialog" aria-modal="true" aria-label="素材预览与编辑">
    <header><div className="image-workbench-title"><strong title={selected.name}>{selected.name}</strong><span>素材预览</span></div><button disabled={!isImage && (mediaBusy || mediaFailed)} onClick={() => void (!isImage ? props.download(displayedMedia).catch(reason => setError(String(reason))) : canvasRef.current && loaded ? props.download({ ...selected, url: canvasRef.current.toDataURL("image/png") }).catch(reason => setError(String(reason))) : undefined)}>下载</button><button onClick={() => setMaximized(!maximized)}>{maximized ? "还原窗口" : "最大化"}</button><button aria-label="关闭素材编辑" onClick={close}>×</button></header>
    {error && <div className="image-workbench-error" role="alert">{error}</div>}
    <div className={`image-workbench-body preview${props.canvasEditor ? " canvas-editor" : ""}`}>
      {isImage ? <main className="image-workbench-center"><fieldset ref={toolBarRef} className={`image-edit-tools${compactTools ? " is-compact" : ""}`} hidden={!canEdit} aria-label="图片编辑工具">
        {tools.filter(([value]) => !compactTools || !["arrow", "rectangle", "ellipse", "crop"].includes(value)).map(([value, label]) => value === "label" ? <div className="image-edit-popover-anchor" key={value}><button type="button" className={tool === value ? "active" : ""} aria-expanded={toolPopover === "label"} aria-haspopup="dialog" onClick={() => selectTool(value)}>{label}</button>{toolPopover === "label" && <div className="image-edit-popover image-label-popover" role="dialog" aria-label="标签设置"><div className="image-label-styles" role="group" aria-label="标签样式">{([["outline", "圆圈数字", "①"], ["filled", "实心圆数字", "❶"]] as const).map(([style, name, sample]) => <button type="button" key={style} className={labelStyle === style ? "active" : ""} aria-label={name} aria-pressed={labelStyle === style} title={name} onClick={() => { setLabelStyle(style); setToolPopover(null); }}><span aria-hidden="true">{sample}</span><small>{name}</small></button>)}</div><div className="image-label-footer"><span>下一个：{nextImageLabelNumber(document)}</span><button type="button" disabled={nextImageLabelNumber(document) === 1} onClick={() => commit({ kind: "resetLabels" })}>重置编号</button></div></div>}</div> : <button className={tool === value ? "active" : ""} key={value} onClick={() => selectTool(value)}>{label}</button>)}
        {([["描边和画笔颜色", color, setColor], ["填充颜色", fillColor, setFillColor]] as const).map(([label, value, setValue]) => <div className="image-edit-color" key={label}><label className={"image-edit-color-swatch" + (!value ? " is-none" : "")} title={label} style={value ? { backgroundColor: value } : undefined}><input type="color" aria-label={label} value={value || "#ef4444"} onClick={() => { if (!value) setValue("#ef4444"); }} onChange={e => setValue(e.target.value)} /></label><button type="button" className="image-edit-color-none" title={`${label}：无颜色`} aria-label={`${label}设为无颜色`} aria-pressed={!value} onClick={() => setValue("")} /></div>)}<div className="image-edit-size" data-tooltip={isAnnotationTool ? "标注尺寸（原图像素）" : "描边粗细（原图像素）"}><input type="number" aria-label={isAnnotationTool ? "标注尺寸" : "画笔粗细"} min="1" max="1000" value={width} onChange={e => (isAnnotationTool ? setAnnotationSize : setStrokeWidth)(Math.max(1, Math.min(1000, Number(e.target.value))))} /><div className="image-edit-size-steps"><button type="button" aria-label="增加尺寸" disabled={width >= 1000} onClick={() => (isAnnotationTool ? setAnnotationSize : setStrokeWidth)(value => Math.min(1000, value + 1))}><span className="image-edit-step-up" /></button><button type="button" aria-label="减小尺寸" disabled={width <= 1} onClick={() => (isAnnotationTool ? setAnnotationSize : setStrokeWidth)(value => Math.max(1, value - 1))}><span className="image-edit-step-down" /></button></div></div>
        {actions}
        {compactTools && <div className="image-edit-popover-anchor image-edit-more"><button type="button" title="更多工具和颜色" aria-label="更多工具和颜色" aria-expanded={toolPopover === "more"} onClick={() => setToolPopover(toolPopover === "more" ? null : "more")}>⋯</button>{toolPopover === "more" && <div className="image-edit-popover image-edit-more-menu" role="group" aria-label="更多工具和颜色">{tools.filter(([value]) => ["arrow", "rectangle", "ellipse", "crop"].includes(value)).map(([value, label]) => <button type="button" className={tool === value ? "active" : ""} key={value} onClick={() => selectTool(value)}>{label}</button>)}<button type="button" onClick={() => setColor("")}>描边无色</button><button type="button" onClick={() => setFillColor("")}>填充无色</button></div>}</div>}
      </fieldset>
      <div className="image-edit-workspace">
        <div ref={stageRef} className="image-edit-stage" onWheel={e => setZoom(current => Math.max(.1, Math.min(8, current * (e.deltaY < 0 ? 1.1 : .9))))}>{!loaded && <p>正在读取图片…</p>}<div className="image-edit-canvas-wrap" style={{ width: canvasSize.width * canvasFit, height: canvasSize.height * canvasFit, transform: `translate(${offset.x}px, ${offset.y}px) scale(${zoom})` }}><canvas ref={canvasRef} hidden={!loaded} onPointerDown={down} onDoubleClick={e => { if (!canEdit) return; const rect = e.currentTarget.getBoundingClientRect(); editTextAt({ x: (e.clientX - rect.left) * e.currentTarget.width / rect.width, y: (e.clientY - rect.top) * e.currentTarget.height / rect.height }); }} onPointerMove={move} onPointerUp={up} onPointerCancel={() => { const wasPreviewing = drag.current?.previewing; drag.current = null; clearPreview(); if (wasPreviewing) paint(); }} style={{ cursor: tool === "move" || !canEdit ? "grab" : "crosshair" }} /><canvas ref={previewRef} className="image-edit-preview" aria-hidden="true" />{cropStyle && <div className="image-edit-crop" style={cropStyle} />}{textDraft && <input autoFocus aria-label="编辑图片文字" className="image-edit-inline-text" value={textDraft.text} style={{ left: textDraft.point.x * canvasFit, top: textDraft.point.y * canvasFit, fontSize: textDraft.size * canvasFit, color: textDraft.color, width: Math.max(80, Math.min(300, canvasSize.width * canvasFit - textDraft.point.x * canvasFit)) }} onChange={e => { const draft = { ...textDraft, text: e.target.value }; textDraftRef.current = draft; setTextDraft(draft); }} onBlur={finishText} onKeyDown={e => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); e.currentTarget.blur(); } }} onPointerDown={e => e.stopPropagation()} />}</div></div>
      </div>
      <footer>{status && <span className="image-edit-status" role="status">{status}</span>}{previewImages.length > 1 && previewIndex >= 0 && <nav className="image-preview-navigation" aria-label="本条回复的生成图片"><button aria-label="上一张生成图片" disabled={previewIndex === 0} onClick={() => select(previewImages[previewIndex - 1])}>上一张</button><span>{previewIndex + 1} / {previewImages.length}</span><button aria-label="下一张生成图片" disabled={previewIndex === previewImages.length - 1} onClick={() => select(previewImages[previewIndex + 1])}>下一张</button></nav>}<button onClick={() => { setZoom(1); setOffset({ x: 0, y: 0 }); }}>重置视图</button><span>{Math.round(zoom * 100)}%</span></footer></main> : props.saveMediaEdit && props.resolveMediaSource && props.readWaveform && props.saveScreenshot ? <TemporalMediaEditor key={selected.id} asset={selected} assets={props.images} editing={canEdit} save={props.saveMediaEdit} resolveSource={props.resolveMediaSource} waveform={props.readWaveform} screenshot={props.saveScreenshot} onGuard={(busy, failed) => { mediaGuard.current = { busy, failed }; setMediaBusy(busy); setMediaFailed(failed); if (!busy && !failed) setError(""); }} onDisplayed={setDisplayedMedia} onAttach={asset => attach(asset)} /> : <main className="image-workbench-center">素材编辑不可用。</main>}
      <aside className="image-preview-prompt" aria-label="素材提示词">
        <header><strong>生成提示词</strong><div className="image-preview-prompt-actions"><button type="button" className={sendImage ? "active" : ""} aria-pressed={sendImage} disabled={regenerating || !props.onRegenerate} title="开启后，重新生成会连同当前图片一起发送" onClick={() => setSendImage(current => !current)}>发送图片</button><button type="button" disabled={!promptDraft.trim() || regenerating || !props.onRegenerate} title="按当前提示词重新生成图片，并保存为新版本" onClick={() => void regenerate()}>{regenerating ? "生成中…" : "重新生成"}</button><button type="button" disabled={!promptDraft} onClick={() => void copyPrompt()}>{promptCopied ? "已复制" : "复制"}</button></div></header>
        <div className="image-preview-prompt-meta"><span>素材名称</span><strong title={selected.name}>{selected.name}</strong></div>
        <div className="image-preview-prompt-meta"><span>来源</span><strong title={selected.source ?? ""}>{selected.source || "未记录"}</strong></div>
        <div className="image-preview-prompt-body"><textarea aria-label="生成提示词编辑器" spellCheck={false} value={promptDraft} placeholder="填写生成提示词，可用于重新生成新版本…" disabled={!props.onSavePrompt && !props.onRegenerate} onChange={event => { setPromptDraft(event.target.value); setPromptCopied(false); }} onBlur={() => void savePrompt()} /></div>
        {(promptDirty || promptSaving) && <p className="image-preview-prompt-hint" role="status">{promptSaving ? "正在保存提示词…" : "修改后失焦自动保存，也可直接重新生成"}</p>}
        {promptCopyError && <p className="image-preview-prompt-error" role="alert">{promptCopyError}</p>}
      </aside>
      <div className="image-workbench-shared-chat" hidden ref={chatHostRef} />
    </div></section></div>;
}
