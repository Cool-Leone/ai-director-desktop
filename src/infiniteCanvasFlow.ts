import type { Edge, Node, Viewport } from "@xyflow/react";
import type { ReferenceCanvas2d, ReferenceCanvasItem } from "./canvasTypes";

export type ReferenceFlowNode = Node<{ assetId: string; scale: number }, "asset">;
export type ReferenceFlowEdge = Edge<{ assetId: string }>;

export function organizeReferenceCanvas(canvas: ReferenceCanvas2d, availableIds: ReadonlySet<string>, imageIds: ReadonlySet<string>, sizes: ReadonlyMap<string, { width: number; height: number; sourceY?: number; targetY?: number }>): ReferenceCanvas2d {
  const { nodes, edges } = referenceCanvasToFlow(canvas, availableIds, imageIds);
  if (!nodes.length) return canvas;
  const items = new Map(canvas.items.map(item => [item.id, item]));
  const size = (id: string) => sizes.get(id) ?? (items.get(id)?.type ? { width: 420, height: 400 } : { width: 214 * (items.get(id)?.scale ?? 1), height: 180 * (items.get(id)?.scale ?? 1) });
  const incoming = new Map(nodes.map(node => [node.id, new Set<string>()]));
  const outgoing = new Map(nodes.map(node => [node.id, new Set<string>()]));
  for (const edge of edges) { incoming.get(edge.target)?.add(edge.source); outgoing.get(edge.source)?.add(edge.target); }
  const connected = nodes.filter(node => incoming.get(node.id)!.size || outgoing.get(node.id)!.size);
  const isolated = nodes.filter(node => !incoming.get(node.id)!.size && !outgoing.get(node.id)!.size);
  const order = (a: ReferenceFlowNode, b: ReferenceFlowNode) => a.position.y - b.position.y || a.position.x - b.position.x || a.id.localeCompare(b.id);
  const depths = new Map<string, number>();
  const remaining = new Set(connected.map(node => node.id));
  while (remaining.size) {
    const ready = connected.filter(node => remaining.has(node.id) && [...incoming.get(node.id)!].every(id => !remaining.has(id))).sort(order);
    if (!ready.length) ready.push(connected.filter(node => remaining.has(node.id)).sort(order)[0]);
    for (const node of ready) {
      depths.set(node.id, Math.max(0, ...[...incoming.get(node.id)!].filter(id => depths.has(id)).map(id => depths.get(id)! + 1)));
      remaining.delete(node.id);
    }
  }
  const positions = new Map<string, { x: number; y: number }>();
  const gapX = 110, gapY = 70, originX = 70, originY = 70;
  let x = originX;
  const maxDepth = Math.max(-1, ...depths.values());
  for (let depth = 0; depth <= maxDepth; depth++) {
    const column = connected.filter(node => depths.get(node.id) === depth).sort(order);
    let nextY = -Infinity;
    for (const node of column) {
      const targetY = size(node.id).targetY ?? size(node.id).height / 2;
      const anchors = [...incoming.get(node.id)!].filter(id => positions.has(id)).map(id => positions.get(id)!.y + (size(id).sourceY ?? size(id).height / 2) - targetY);
      const preferredY = anchors.length ? anchors.reduce((sum, value) => sum + value, 0) / anchors.length : originY;
      const y = Math.max(nextY, preferredY);
      positions.set(node.id, { x, y });
      nextY = y + size(node.id).height + gapY;
    }
    x += Math.max(0, ...column.map(node => size(node.id).width)) + gapX;
  }
  const top = Math.min(originY, ...[...positions.values()].map(position => position.y));
  if (top < originY) for (const position of positions.values()) position.y += originY - top;
  const bottom = Math.max(originY, ...connected.map(node => positions.get(node.id)!.y + size(node.id).height));
  isolated.sort(order);
  const columns = Math.max(1, Math.ceil(Math.sqrt(isolated.length)));
  const widths = Array.from({ length: columns }, (_, col) => Math.max(0, ...isolated.filter((_, index) => index % columns === col).map(node => size(node.id).width)));
  let y = connected.length ? bottom + gapY : originY;
  for (let row = 0; row * columns < isolated.length; row++) {
    let gridX = originX;
    const rowNodes = isolated.slice(row * columns, (row + 1) * columns);
    rowNodes.forEach((node, col) => { positions.set(node.id, { x: gridX, y }); gridX += widths[col] + gapX; });
    y += Math.max(...rowNodes.map(node => size(node.id).height)) + gapY;
  }
  return { ...canvas, items: canvas.items.map(item => positions.has(item.id) ? { ...item, ...positions.get(item.id)! } : item) };
}

export function removeCanvasReference(item: ReferenceCanvasItem, assetId: string): Partial<ReferenceCanvasItem> {
  const ids = item.referenceIds ?? [];
  const removed = ids.indexOf(assetId) + 1;
  if (!removed) return {};
  const referenceNodeIds = { ...item.referenceNodeIds };
  delete referenceNodeIds[assetId];
  return {
    referenceNodeIds,
    referenceIds: ids.filter(id => id !== assetId),
    prompt: (item.prompt ?? "").replace(/@图(\d+)/g, (match, number: string) => Number(number) === removed ? `[已移除图${number}]` : Number(number) > removed ? `@图${Number(number) - 1}` : match),
  };
}

export function referenceCanvasToFlow(canvas: ReferenceCanvas2d, availableIds: ReadonlySet<string>, imageIds: ReadonlySet<string> = new Set()): { nodes: ReferenceFlowNode[]; edges: ReferenceFlowEdge[]; viewport: Viewport } {
  const nodes = canvas.items.filter(item => item.type === "image-generation" || item.type === "video-generation" || item.type === "audio-generation" || item.type === "text" || availableIds.has(item.assetId ?? item.id)).map(item => ({
    id: item.id,
    type: "asset" as const,
    position: { x: item.x, y: item.y },
    data: { assetId: item.id, scale: item.scale ?? 1 },
  }));
  const nodeIds = new Set(nodes.map(node => node.id));
  const edges = canvas.items.filter(item => (item.type === "image-generation" || item.type === "video-generation") && nodeIds.has(item.id)).flatMap(item => (item.referenceIds ?? []).filter(assetId => imageIds.has(assetId) && nodeIds.has(item.referenceNodeIds?.[assetId] ?? assetId)).map(assetId => ({
    id: `reference:${item.referenceNodeIds?.[assetId] ?? assetId}:${item.id}`,
    source: item.referenceNodeIds?.[assetId] ?? assetId,
    sourceHandle: "image-output",
    target: item.id,
    targetHandle: "image-input",
    type: "straight" as const,
    data: { assetId },
  })));
  for (const item of canvas.items) {
    if (!nodeIds.has(item.id)) continue;
    for (const source of item.inputNodeIds ?? []) {
      if (nodeIds.has(source)) edges.push({ id: `node:${source}:${item.id}`, source, sourceHandle: "image-output", target: item.id, targetHandle: "image-input", type: "straight", data: { assetId: source } });
    }
  }
  return {
    nodes,
    edges,
    viewport: { ...canvas.view },
  };
}

export function mergeReferenceFlowPositions(canvas: ReferenceCanvas2d, nodes: readonly ReferenceFlowNode[], viewport: Viewport): ReferenceCanvas2d {
  const positions = new Map(nodes.map(node => [node.id, node.position]));
  return {
    ...canvas,
    items: canvas.items.map(item => {
      const position = positions.get(item.id);
      return position ? { ...item, x: position.x, y: position.y } : item;
    }),
    view: { ...viewport },
  };
}

export function canConnectCanvasNodes(canvas: ReferenceCanvas2d, source: string, target: string): boolean {
  const from = canvas.items.find(item => item.id === source);
  const to = canvas.items.find(item => item.id === target);
  if (!from || !to?.type || (!from.type && to.type !== "text" && to.type !== "audio-generation") || source === target || (to.inputNodeIds ?? []).includes(source)) return false;
  const visited = new Set<string>();
  function reaches(id: string): boolean {
    if (id === target) return true;
    if (visited.has(id)) return false;
    visited.add(id);
    return (canvas.items.find(item => item.id === id)?.inputNodeIds ?? []).some(reaches);
  }
  return !reaches(source);
}

export function resolveCanvasNodePrompt(canvas: ReferenceCanvas2d, item: ReferenceCanvasItem, prompt: string, allowVideoImageInputs = false): string {
  const texts: string[] = [];
  for (const id of item.inputNodeIds ?? []) {
    const source = canvas.items.find(entry => entry.id === id);
    if (!source) throw new Error("上游节点已不存在，请移除对应连线。");
    if (source.type !== "text") {
      const value = source.type === "image-generation" ? source.generatedImagePath : source.type === "video-generation" ? source.generatedVideoPath : source.generatedAudioPath;
      if (!value) throw new Error(`上游${source.label || "生成节点"}尚未生成结果，请先生成上游内容。`);
      if (allowVideoImageInputs && item.type === "video-generation" && source.type === "image-generation") continue;
      throw new Error(`当前生成接口尚不支持直接接收来自${source.label || "上游节点"}的媒体输入，请移除连线或使用支持的中间转换步骤。`);
    }
    if (!source.text?.trim()) throw new Error(`上游${source.label || "文本节点"}为空，请先填写文本。`);
    texts.push(source.text.trim());
  }
  return [...texts, prompt.trim()].filter(Boolean).join("\n\n");
}

export function canvasVideoImageInputs(canvas: ReferenceCanvas2d, item: ReferenceCanvasItem) {
  return (item.inputNodeIds ?? []).flatMap(id => {
    const source = canvas.items.find(entry => entry.id === id);
    return source?.type === "image-generation" ? [{ id, name: source.label || "图片节点", path: source.generatedImagePath ?? "" }] : [];
  });
}

export type CanvasPoint = { x: number; y: number };

// Distance between two screen-space line segments, including parallel and zero-length segments.
export function canvasSegmentsNear(a: CanvasPoint, b: CanvasPoint, c: CanvasPoint, d: CanvasPoint, tolerance = 4): boolean {
  const cross = (p: CanvasPoint, q: CanvasPoint, r: CanvasPoint) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const abC = cross(a, b, c), abD = cross(a, b, d), cdA = cross(c, d, a), cdB = cross(c, d, b);
  if (abC * abD < 0 && cdA * cdB < 0) return true;
  const distance = (p: CanvasPoint, x: CanvasPoint, y: CanvasPoint) => {
    const dx = y.x - x.x, dy = y.y - x.y, length = dx * dx + dy * dy;
    const t = length ? Math.max(0, Math.min(1, ((p.x - x.x) * dx + (p.y - x.y) * dy) / length)) : 0;
    return Math.hypot(p.x - x.x - t * dx, p.y - x.y - t * dy);
  };
  return Math.min(distance(a, c, d), distance(b, c, d), distance(c, a, b), distance(d, a, b)) <= tolerance;
}

// Copies are independent canvas objects; media stays in the project library.
export function cloneCanvasItems(items: readonly ReferenceCanvasItem[], offset: CanvasPoint, makeId: () => string = () => crypto.randomUUID()): ReferenceCanvasItem[] {
  const ids = new Map(items.map(item => [item.id, `${item.type ?? "asset"}-${makeId()}`]));
  return items.map(item => {
    const { generatedImagePath, generatedVideoPath, generatedVideoHistory, generatedAudioPath, musicAudioPath, ...rest } = structuredClone(item);
    void generatedImagePath; void generatedVideoPath; void generatedVideoHistory; void generatedAudioPath; void musicAudioPath;
    const referenceNodeIds: Record<string, string> = {};
    for (const assetId of item.referenceIds ?? []) {
      const source = item.referenceNodeIds?.[assetId] ?? assetId;
      if (ids.has(source)) referenceNodeIds[assetId] = ids.get(source)!;
    }
    return { ...rest, id: ids.get(item.id)!, ...(!item.type ? { assetId: item.assetId ?? item.id } : {}), x: item.x + offset.x, y: item.y + offset.y,
      inputNodeIds: item.inputNodeIds?.filter(id => ids.has(id)).map(id => ids.get(id)!),
      referenceNodeIds: Object.keys(referenceNodeIds).length ? referenceNodeIds : undefined };
  });
}
