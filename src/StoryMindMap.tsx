import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent, type KeyboardEvent } from "react";
import { addMindMapNode, deleteMindMapBranch, moveMindMapNode, normalizeStoryMindMap, STORY_STAGES, type StoryMindMapData, type StoryMindMapNode } from "./storyMindMapModel";

const colors = ["#a38beb", "#65a9ee", "#59c0af", "#e6b364"];
type EditSession = { id: string; draft: string; parentId?: string };
type DropTarget = { id: string; position: "before" | "after" | "inside" };

export function StoryMindMap({ data, title, onChange, disabled = false }: {
  data?: StoryMindMapData; title: string; onChange: (data: StoryMindMapData) => void; disabled?: boolean;
}) {
  const document = useMemo(() => normalizeStoryMindMap(data, title), [data, title]);
  const current = useRef(document); current.current = document;
  const notify = useRef(onChange); notify.current = onChange;
  const [editing, setEditing] = useState<EditSession | null>(null);
  const editRef = useRef(editing); editRef.current = editing;
  const input = useRef<HTMLTextAreaElement>(null);
  const section = useRef<HTMLElement>(null);
  const dragged = useRef<string | null>(null);
  const [drop, setDrop] = useState<DropTarget | null>(null);
  const history = useRef<{ undo: StoryMindMapNode[][]; redo: StoryMindMapNode[][] }>({ undo: [], redo: [] });

  const publish = (nodes: StoryMindMapNode[]) => {
    // Canvas coordinates no longer control the inline editor.
    const { viewport: _viewport, ...rest } = current.current;
    const next: StoryMindMapData = { ...rest, nodes };
    current.current = next; notify.current(next);
  };
  const changeNodes = (nodes: StoryMindMapNode[]) => {
    if (nodes === current.current.nodes) return;
    history.current.undo.push(current.current.nodes);
    if (history.current.undo.length > 100) history.current.undo.shift();
    history.current.redo = [];
    publish(nodes);
  };
  useEffect(() => {
    if (!data || data.version !== 2) notify.current(current.current);
  }, [data]);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
    input.current?.scrollIntoView({ block: "nearest" });
  }, [editing?.id]);
  useLayoutEffect(() => {
    if (!input.current) return;
    input.current.style.height = "0px";
    input.current.style.height = `${input.current.scrollHeight}px`;
  }, [editing?.draft]);

  const focusEvent = (id: string) => {
    requestAnimationFrame(() => {
      const row = Array.from(section.current?.querySelectorAll<HTMLElement>("[data-event-id]") ?? []).find(element => element.dataset.eventId === id);
      (row?.querySelector<HTMLButtonElement>(".story-event-text") ?? section.current)?.focus({ preventScroll: true });
    });
  };
  const finishEdit = (cancel = false, focus = false) => {
    const session = editRef.current;
    if (!session) return;
    editRef.current = null; setEditing(null);
    if (!cancel && !disabled) {
      const text = session.draft.trim();
      if (session.parentId) {
        // Empty or cancelled drafts never leave placeholder events in the project.
        if (text) changeNodes(addMindMapNode(current.current.nodes, session.parentId, "child", session.id).map(node => node.id === session.id ? { ...node, text } : node));
      } else {
        const before = current.current.nodes.find(node => node.id === session.id);
        if (before && before.text !== text) changeNodes(current.current.nodes.map(node => node.id === session.id ? { ...node, text } : node));
      }
    }
    if (focus) focusEvent(session.parentId && (cancel || !session.draft.trim()) ? session.parentId : session.id);
  };
  const beginEdit = (node: StoryMindMapNode) => {
    if (disabled) return;
    if (editRef.current?.id === node.id) return;
    finishEdit();
    const session = { id: node.id, draft: node.text };
    editRef.current = session; setEditing(session);
  };
  const add = (parentId: string) => {
    if (disabled) return;
    finishEdit();
    const session = { id: crypto.randomUUID(), parentId, draft: "" };
    editRef.current = session; setEditing(session);
  };
  const remove = (id: string) => {
    if (disabled) return;
    const parentId = current.current.nodes.find(node => node.id === id)?.parentId;
    changeNodes(deleteMindMapBranch(current.current.nodes, id));
    if (parentId) focusEvent(parentId);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.target instanceof HTMLTextAreaElement || disabled) return;
    if ((event.ctrlKey || event.metaKey) && ["z", "y"].includes(event.key.toLowerCase())) {
      event.preventDefault();
      const kind = event.key.toLowerCase() === "y" || event.shiftKey ? "redo" : "undo";
      const nodes = history.current[kind].pop();
      if (!nodes) return;
      history.current[kind === "undo" ? "redo" : "undo"].push(current.current.nodes);
      publish(nodes);
    }
  };
  const dragOver = (id: string, event: DragEvent<HTMLElement>, stage = false) => {
    if (disabled || !dragged.current || dragged.current === id) return;
    event.preventDefault(); event.stopPropagation();
    event.dataTransfer.dropEffect = "move";
    const bounds = event.currentTarget.getBoundingClientRect();
    const position = stage ? "inside" : event.clientY < bounds.top + bounds.height / 2 ? "before" : "after";
    setDrop({ id, position });
  };
  const dropNode = (id: string, event: DragEvent<HTMLElement>, stage = false) => {
    if (!dragged.current || disabled) return;
    event.preventDefault(); event.stopPropagation();
    const position = stage ? "inside" : drop?.id === id ? drop.position : "after";
    changeNodes(moveMindMapNode(current.current.nodes, dragged.current, id, position));
    dragged.current = null; setDrop(null);
  };
  const nodes = editing?.parentId ? [...document.nodes, { id: editing.id, parentId: editing.parentId, text: "" }] : document.nodes;
  const children = new Map<string, StoryMindMapNode[]>();
  for (const node of nodes) if (node.parentId) children.set(node.parentId, [...(children.get(node.parentId) ?? []), node]);
  // 按阶段内实际显示顺序渐淡，子事件延续父事件的色阶，拖动后自动更新。
  const eventTints = new Map<string, string>();
  for (const stage of STORY_STAGES) {
    const ordered: StoryMindMapNode[] = [];
    const collect = (parentId: string) => {
      for (const node of children.get(parentId) ?? []) { ordered.push(node); collect(node.id); }
    };
    collect(stage.id);
    ordered.forEach((node, index) => eventTints.set(node.id, `${18 - 10 * index / Math.max(ordered.length - 1, 1)}%`));
  }
  const renderEvents = (parentId: string, stageName?: string) => <ul className="story-event-list" aria-label={stageName ? `${stageName}事件` : "子事件"}>
    {(children.get(parentId) ?? []).map(node => <li key={node.id}>
      <div data-event-id={node.id} className={`story-event${drop?.id === node.id ? ` drop-${drop.position}` : ""}${editing?.id === node.id ? " is-editing" : ""}`}
        style={{ "--event-tint": eventTints.get(node.id) } as CSSProperties}
        draggable={!disabled && !editing}
        onDragStart={event => { dragged.current = node.id; event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plain", node.id); }}
        onDragEnd={() => { dragged.current = null; setDrop(null); }}
        onDragOver={event => dragOver(node.id, event)} onDrop={event => dropNode(node.id, event)}
        onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setDrop(null); }}>
        <span className="story-event-grip" aria-hidden="true">⠿</span>
        {editing?.id === node.id ? <textarea ref={input} className="story-event-input" aria-label="编辑事件内容" placeholder="写下这个阶段发生的事…" value={editing.draft} maxLength={2000} disabled={disabled}
          onChange={event => { const session = { ...editing, draft: event.target.value }; editRef.current = session; setEditing(session); }}
          onBlur={() => finishEdit()} onKeyDown={event => {
            event.stopPropagation();
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Escape") { event.preventDefault(); finishEdit(true, true); }
            else if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); finishEdit(false, true); }
          }} /> : <button type="button" className="story-event-text" disabled={disabled} onClick={() => beginEdit(node)}>{node.text || "点击填写事件"}</button>}
        {editing?.id !== node.id && <div className="story-event-actions">
          <button type="button" aria-label={`为“${node.text || "未填写事件"}”添加子事件`} title="添加子事件" disabled={disabled} onClick={() => add(node.id)}>＋</button>
          <button type="button" aria-label={`删除“${node.text || "未填写事件"}”`} title="删除事件及其子事件" disabled={disabled} onClick={() => remove(node.id)}>×</button>
        </div>}
      </div>
      {children.has(node.id) && renderEvents(node.id)}
    </li>)}
  </ul>;

  return <section ref={section} className="story-stages" aria-label="故事四阶段" tabIndex={-1} onKeyDown={onKeyDown}>
    {STORY_STAGES.map((stage, index) => <section key={stage.id} className={`story-stage${drop?.id === stage.id ? " is-drop-target" : ""}`} aria-labelledby={`heading-${stage.id}`}
      style={{ "--stage-color": colors[index] } as CSSProperties}
      onDragOver={event => dragOver(stage.id, event, true)} onDrop={event => dropNode(stage.id, event, true)}
      onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setDrop(null); }}>
      <div className="story-stage-heading">
        <h3 id={`heading-${stage.id}`}>{stage.text}</h3>
        <button type="button" className="story-stage-add" aria-label={`在${stage.text}添加事件`} title={`在${stage.text}添加事件`} disabled={disabled} onClick={() => add(stage.id)}><span aria-hidden="true">＋</span>添加事件</button>
      </div>
      {index < STORY_STAGES.length - 1 && <span className="story-stage-arrow" aria-hidden="true">→</span>}
      {renderEvents(stage.id, stage.text)}
    </section>)}
  </section>;
}
