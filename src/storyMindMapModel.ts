export type StoryMindMapNode = { id: string; parentId: string | null; text: string; collapsed?: boolean };
export type MindMapViewport = { x: number; y: number; zoom: number };
export type StoryMindMapData = {
  version: 1 | 2;
  nodes: StoryMindMapNode[];
  textPanelRatio?: number;
  viewport?: MindMapViewport;
};

export const STORY_STAGES = [
  { id: "stage-opening", text: "开端", hint: "故事从哪里开始？" },
  { id: "stage-development", text: "发展", hint: "接下来发生了什么？" },
  { id: "stage-climax", text: "高潮", hint: "冲突如何到达顶点？" },
  { id: "stage-ending", text: "结束", hint: "故事最终如何收尾？" },
] as const;
export const isStoryStage = (id: string) => STORY_STAGES.some(stage => stage.id === id);
export const clampTextPanelRatio = (ratio: number) => Math.max(.22, Math.min(.65, ratio));
export const clampMapZoom = (zoom: number) => Math.max(.25, Math.min(2, zoom));

export function createStoryMindMap(): StoryMindMapData {
  return { version: 2, nodes: STORY_STAGES.map(({ id, text }) => ({ id, parentId: null, text })) };
}

// Keep authored legacy ideas while replacing the old category scaffolding with four stages.
export function normalizeStoryMindMap(value?: StoryMindMapData, legacyTitle?: string): StoryMindMapData {
  if (!value || !Array.isArray(value.nodes)) return createStoryMindMap();
  const ids = new Set<string>();
  const source = value.nodes.filter(node => {
    if (!node || typeof node.id !== "string" || !node.id || ids.has(node.id)) return false;
    ids.add(node.id); return true;
  }).map(node => ({ id: node.id, parentId: typeof node.parentId === "string" ? node.parentId : null,
    text: typeof node.text === "string" ? node.text : "", collapsed: Boolean(node.collapsed) }));
  const legacy = value.version !== 2;
  const oldRoot = legacy ? source.find(node => node.parentId === null) : undefined;
  const removed = new Set<string>();
  if (oldRoot) {
    if (!oldRoot.text.trim() || oldRoot.text.trim() === legacyTitle?.trim()) removed.add(oldRoot.id);
    for (const node of source) if (node.parentId === oldRoot.id && ["人物", "世界观", "核心冲突", "情节"].includes(node.text)) removed.add(node.id);
    for (const node of source) if (["新想法", "新事件"].includes(node.text.trim()) || !node.text.trim()) removed.add(node.id);
  }
  const stages = createStoryMindMap().nodes.map(stage => ({ ...stage,
    collapsed: !legacy && Boolean(source.find(node => node.id === stage.id)?.collapsed) }));
  // Reserve stage IDs so malformed legacy documents cannot overwrite the headings.
  const renamed = new Map(source.filter(node => legacy && isStoryStage(node.id)).map(node => {
    let id = `legacy-${node.id}`;
    while (ids.has(id)) id = `legacy-${id}`;
    ids.add(id); return [node.id, id];
  }));
  const events: StoryMindMapNode[] = source.filter(node => !removed.has(node.id) && (legacy || !isStoryStage(node.id)))
    .map(node => ({ ...node, id: renamed.get(node.id) ?? node.id,
      parentId: node.parentId && !removed.has(node.parentId) ? renamed.get(node.parentId) ?? node.parentId : STORY_STAGES[0].id }));
  const byId = new Map([...stages, ...events].map(node => [node.id, node]));
  for (const node of events) {
    const seen = new Set([node.id]);
    let cursor = node.parentId;
    while (cursor && byId.has(cursor) && !seen.has(cursor)) {
      seen.add(cursor); cursor = byId.get(cursor)!.parentId;
    }
    if (cursor || !node.parentId) node.parentId = STORY_STAGES[0].id;
  }
  const viewport = value.viewport;
  return { version: 2, nodes: [...stages, ...events],
    ...(Number.isFinite(value.textPanelRatio) ? { textPanelRatio: clampTextPanelRatio(value.textPanelRatio!) } : {}),
    ...(!legacy && viewport && [viewport.x, viewport.y, viewport.zoom].every(Number.isFinite)
      ? { viewport: { x: viewport.x, y: viewport.y, zoom: clampMapZoom(viewport.zoom) } } : {}),
  };
}

export function addMindMapNode(nodes: StoryMindMapNode[], selectedId: string, kind: "child" | "sibling", id: string): StoryMindMapNode[] {
  const selected = nodes.find(node => node.id === selectedId);
  if (!selected || nodes.some(node => node.id === id)) return nodes;
  const parentId = kind === "sibling" ? selected.parentId : selected.id;
  if (!parentId) return nodes;
  const result = nodes.map(node => node.id === parentId ? { ...node, collapsed: false } : node);
  const newNode = { id, parentId, text: "新事件" };
  if (kind === "sibling") result.splice(result.findIndex(node => node.id === selectedId) + 1, 0, newNode);
  else result.push(newNode);
  return result;
}

export function deleteMindMapBranch(nodes: StoryMindMapNode[], id: string): StoryMindMapNode[] {
  if (isStoryStage(id) || !nodes.some(node => node.id === id && node.parentId !== null)) return nodes;
  const removed = new Set([id]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const node of nodes) if (node.parentId && removed.has(node.parentId) && !removed.has(node.id)) { removed.add(node.id); changed = true; }
  }
  return nodes.filter(node => !removed.has(node.id));
}

// Stage drops append events; event drops insert before/after or nest inside.
export function moveMindMapNode(nodes: StoryMindMapNode[], id: string, targetId: string, position: "before" | "after" | "inside"): StoryMindMapNode[] {
  const source = nodes.find(node => node.id === id), target = nodes.find(node => node.id === targetId);
  if (!source || !target || isStoryStage(id) || id === targetId || (isStoryStage(targetId) && position !== "inside")) return nodes;
  const byId = new Map(nodes.map(node => [node.id, node]));
  let cursor: StoryMindMapNode | undefined = target;
  const visited = new Set<string>();
  while (cursor) {
    if (cursor.id === id || visited.has(cursor.id)) return nodes;
    visited.add(cursor.id); cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
  }
  const parentId = position === "inside" ? target.id : target.parentId;
  if (!parentId) return nodes;
  const result = nodes.filter(node => node.id !== id).map(node => node.id === parentId ? { ...node, collapsed: false } : node);
  const index = position === "inside" ? result.length : result.findIndex(node => node.id === targetId) + (position === "after" ? 1 : 0);
  result.splice(index, 0, { ...source, parentId });
  return result;
}
