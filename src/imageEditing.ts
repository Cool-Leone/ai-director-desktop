export type Point = { x: number; y: number };
export type ImageOperation =
  | { kind: "brush" | "arrow" | "rectangle" | "ellipse"; points: Point[]; color: string; fillColor?: string; width: number }
  | { kind: "text"; point: Point; text: string; color: string; size: number }
  | { kind: "label"; point: Point; number: number; style: "outline" | "filled"; color: string; size: number }
  | { kind: "resetLabels" }
  | { kind: "layerChange"; target: number; visible?: boolean; opacity?: number; dx?: number; dy?: number; order?: "up" | "down"; deleted?: boolean; text?: string }
  | { kind: "crop"; x: number; y: number; width: number; height: number }
  | { kind: "replace"; sourceId: string }
  | { kind: "rotate" }
  | { kind: "flip" };
export type ImageEditDocument = { sourceId: string; copyId: string; operations: ImageOperation[]; cursor: number };

type DrawingOperation = Extract<ImageOperation, { color: string }>;
export type ImageLayer = { id: number; operation: DrawingOperation; visible: boolean; opacity: number; dx: number; dy: number };

export function imageLayers(operations: ImageOperation[]): ImageLayer[] {
  const layers: ImageLayer[] = [];
  operations.forEach((operation, index) => {
    if (operation.kind === "crop" || operation.kind === "rotate" || operation.kind === "flip" || operation.kind === "replace") {
      layers.length = 0;
    } else if (operation.kind === "layerChange") {
      const at = layers.findIndex(layer => layer.id === operation.target);
      if (at < 0) return;
      if (operation.deleted) { layers.splice(at, 1); return; }
      const layer = layers[at];
      if (operation.text !== undefined && layer.operation.kind === "text") layer.operation = { ...layer.operation, text: operation.text };
      if (operation.visible !== undefined) layer.visible = operation.visible;
      if (operation.opacity !== undefined) layer.opacity = Math.max(0, Math.min(1, operation.opacity));
      layer.dx += operation.dx ?? 0; layer.dy += operation.dy ?? 0;
      const next = operation.order === "up" ? at + 1 : operation.order === "down" ? at - 1 : at;
      if (next >= 0 && next < layers.length && next !== at) [layers[at], layers[next]] = [layers[next], layers[at]];
    } else if (operation.kind !== "resetLabels") {
      layers.push({ id: index, operation, visible: true, opacity: 1, dx: 0, dy: 0 });
    }
  });
  return layers;
}

export function appendImageOperation(document: ImageEditDocument, operation: ImageOperation): ImageEditDocument {
  const operations = [...document.operations.slice(0, document.cursor), operation];
  return { ...document, operations, cursor: operations.length };
}

export function nextImageLabelNumber(document: ImageEditDocument): number {
  let max = 0;
  for (const operation of document.operations.slice(0, document.cursor)) {
    if (operation.kind === "resetLabels") max = 0;
    else if (operation.kind === "label") max = Math.max(max, operation.number);
  }
  return max + 1;
}

export function drawImageOperation(ctx: CanvasRenderingContext2D, operation: ImageOperation): void {
  if (operation.kind === "crop" || operation.kind === "rotate" || operation.kind === "flip" || operation.kind === "replace" || operation.kind === "resetLabels" || operation.kind === "layerChange") return;
  if (operation.color) { ctx.strokeStyle = operation.color; ctx.fillStyle = operation.color; }
  ctx.lineCap = "round"; ctx.lineJoin = "round";
  if (operation.kind === "text") { if (!operation.color) return; ctx.font = `${operation.size}px "AI Director Sans", sans-serif`; ctx.textBaseline = "top"; ctx.fillText(operation.text, operation.point.x, operation.point.y); return; }
  if (operation.kind === "label") {
    if (!operation.color) return;
    const radius = operation.size / 2;
    ctx.save();
    ctx.beginPath(); ctx.arc(operation.point.x, operation.point.y, radius, 0, Math.PI * 2);
    ctx.lineWidth = Math.max(1, operation.size / 14);
    if (operation.style === "filled") ctx.fill(); else ctx.stroke();
    if (operation.style === "filled") {
      const rgb = operation.color.match(/^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i);
      const brightness = rgb ? (parseInt(rgb[1], 16) * 299 + parseInt(rgb[2], 16) * 587 + parseInt(rgb[3], 16) * 114) / 1000 : 0;
      ctx.fillStyle = brightness >= 150 ? "#000000" : "#ffffff";
    }
    ctx.font = `bold ${operation.size * .55}px "AI Director Sans", sans-serif`;
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillText(String(operation.number), operation.point.x, operation.point.y, operation.size * .75);
    ctx.restore(); return;
  }
  ctx.lineWidth = operation.width;
  const start = operation.points[0], end = operation.points[operation.points.length - 1];
  if (!start || !end) return;
  ctx.beginPath();
  if (operation.kind === "brush") {
    ctx.moveTo(start.x, start.y); for (const point of operation.points) ctx.lineTo(point.x, point.y);
    if (operation.points.length === 1 && operation.color) { ctx.arc(start.x, start.y, operation.width / 2, 0, Math.PI * 2); ctx.fill(); }
  } else if (operation.kind === "rectangle") ctx.rect(start.x, start.y, end.x - start.x, end.y - start.y);
  else if (operation.kind === "ellipse") ctx.ellipse((start.x + end.x) / 2, (start.y + end.y) / 2, Math.abs(end.x - start.x) / 2, Math.abs(end.y - start.y) / 2, 0, 0, Math.PI * 2);
  else {
    ctx.moveTo(start.x, start.y); ctx.lineTo(end.x, end.y);
    const angle = Math.atan2(end.y - start.y, end.x - start.x), length = Math.max(15, operation.width * 4);
    for (const offset of [-Math.PI / 6, Math.PI / 6]) { ctx.moveTo(end.x, end.y); ctx.lineTo(end.x - length * Math.cos(angle + offset), end.y - length * Math.sin(angle + offset)); }
  }
  if ((operation.kind === "rectangle" || operation.kind === "ellipse") && operation.fillColor) { ctx.fillStyle = operation.fillColor; ctx.fill(); }
  if (operation.color) ctx.stroke();
}

export function renderImageEdits(image: HTMLImageElement, operations: ImageOperation[], replacements: ReadonlyMap<string, HTMLImageElement> = new Map()): HTMLCanvasElement {
  let canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
  canvas.getContext("2d")!.drawImage(image, 0, 0);
  const renderSegment = (end: number) => {
    for (const layer of imageLayers(operations.slice(0, end))) {
      if (!layer.visible) continue;
      const ctx = canvas.getContext("2d")!;
      ctx.save(); ctx.globalAlpha = layer.opacity; ctx.translate(layer.dx, layer.dy);
      drawImageOperation(ctx, layer.operation); ctx.restore();
    }
  };
  for (let index = 0; index < operations.length; index++) {
    const operation = operations[index];
    if (operation.kind === "replace") {
      renderSegment(index);
      const replacement = replacements.get(operation.sourceId);
      if (!replacement) throw new Error("Replacement image unavailable.");
      canvas = document.createElement("canvas");
      canvas.width = replacement.naturalWidth; canvas.height = replacement.naturalHeight;
      canvas.getContext("2d")!.drawImage(replacement, 0, 0);
      continue;
    }
    if (operation.kind === "crop" || operation.kind === "rotate" || operation.kind === "flip") {
      renderSegment(index);
      const next = document.createElement("canvas");
      next.width = operation.kind === "crop" ? operation.width : operation.kind === "rotate" ? canvas.height : canvas.width;
      next.height = operation.kind === "crop" ? operation.height : operation.kind === "rotate" ? canvas.width : canvas.height;
      const ctx = next.getContext("2d")!;
      if (operation.kind === "crop") ctx.drawImage(canvas, operation.x, operation.y, operation.width, operation.height, 0, 0, next.width, next.height);
      else if (operation.kind === "rotate") { ctx.translate(next.width, 0); ctx.rotate(Math.PI / 2); ctx.drawImage(canvas, 0, 0); }
      else { ctx.translate(next.width, 0); ctx.scale(-1, 1); ctx.drawImage(canvas, 0, 0); }
      canvas = next; continue;
    }
  }
  renderSegment(operations.length);
  return canvas;
}
