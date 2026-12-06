import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Background, ReactFlow, ReactFlowProvider, ConnectionLineType, addEdge, useEdgesState, useNodesState, useReactFlow, type Connection, type EdgeChangeset, type Node, type NodeChangeset, type NodeProps, type Viewport } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import type { ReferenceCanvas2d } from "./canvasTypes";
import { canvasSegmentsNear, canConnectCanvasNodes, cloneCanvasItems, mergeReferenceFlowPositions, referenceCanvasToFlow, removeCanvasReference, type ReferenceFlowEdge, type ReferenceFlowNode } from "./infiniteCanvasFlow";

type AssetNode = Node<{ assetId: string; scale: number; content: ReactNode }, "asset">;
type CutGesture = { origin: { x: number; y: number }; last: { x: number; y: number }; points: { x: number; y: number }[]; edgeIds: Set<string>; moved: boolean };
type CopyDrag = { x: number; y: number; zoom: number; items: ReferenceCanvas2d["items"]; ghosts: HTMLElement[]; moved: boolean };
type RightConnection = { source: string; start: { clientX: number; clientY: number }; origin: { clientX: number; clientY: number }; point: { clientX: number; clientY: number } };
type BoxSelection = { x: number; y: number; currentX: number; currentY: number; initial: Set<string>; append: boolean; moved: boolean };
type Props = {
  canvas: ReferenceCanvas2d;
  availableIds: ReadonlySet<string>;
  imageIds: ReadonlySet<string>;
  disabled: boolean;
  connectionsDisabled: boolean;
  renderCard: (id: string, selected: boolean) => ReactNode;
  onChange: (canvas: ReferenceCanvas2d) => void;
  onDropReference: (id: string, x: number, y: number) => boolean;
  onEmptyContextMenu: (x: number, y: number) => void;
  onNodeContextMenu: (nodeId: string, assetIds: string[], x: number, y: number) => void;
};

function AssetCard({ data, selected }: NodeProps<AssetNode>) {
  return <div data-flow-selected={selected || undefined}>{data.content}</div>;
}
const nodeTypes = { asset: AssetCard };

function FlowView(props: Props) {
  const { setViewport, getViewport, screenToFlowPosition } = useReactFlow();
  const latest = useRef(props);
  latest.current = props;
  const dragging = useRef(false);
  const clipboard = useRef<ReferenceCanvas2d["items"]>();
  const pointer = useRef<{ x: number; y: number }>();
  const pendingSelection = useRef<string[]>();
  const boxSelection = useRef<BoxSelection>();
  const suppressBoxClick = useRef(false);
  const [boxRect, setBoxRect] = useState<{ left: number; top: number; width: number; height: number }>();
  const copyDrag = useRef<CopyDrag>();
  function addCopies(items: ReferenceCanvas2d["items"], x: number, y: number) {
    const copies = cloneCanvasItems(items, { x, y });
    if (!copies.length) return;
    pendingSelection.current = copies.map(item => item.id);
    latest.current.onChange({ ...latest.current.canvas, items: [...latest.current.canvas.items, ...copies] });
  }
  useEffect(() => {
    function keydown(event: KeyboardEvent) {
      if (latest.current.connectionsDisabled || event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey || !(event.ctrlKey || event.metaKey)) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable]:not([contenteditable=false])") || (target && target !== document.body && !target.closest(".reference-canvas-stage"))) return;
      const key = event.key.toLowerCase();
      if (key === "c") {
        const selected = new Set(nodesRef.current.filter(node => node.selected).map(node => node.id));
        const items = latest.current.canvas.items.filter(item => selected.has(item.id));
        if (!items.length) return;
        clipboard.current = structuredClone(items); event.preventDefault();
      } else if (key === "v" && clipboard.current?.length) {
        const rect = interactionLayer.current?.getBoundingClientRect(), point = pointer.current;
        if (!rect || !point || point.x < rect.left || point.x > rect.right || point.y < rect.top || point.y > rect.bottom) return;
        const position = screenToFlowPosition(point);
        const left = Math.min(...clipboard.current.map(item => item.x));
        const top = Math.min(...clipboard.current.map(item => item.y));
        event.preventDefault(); addCopies(clipboard.current, position.x - left, position.y - top);
      }
    }
    function clearDrag() { copyDrag.current?.ghosts.forEach(ghost => ghost.remove()); copyDrag.current = undefined; }
    function move(event: MouseEvent) {
      pointer.current = { x: event.clientX, y: event.clientY };
      const drag = copyDrag.current;
      if (!drag) return;
      if (!(event.buttons & 1) || latest.current.connectionsDisabled) { clearDrag(); return; }
      const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) < 5) return;
      drag.moved = true;
      drag.ghosts.forEach(ghost => { ghost.style.visibility = "visible"; ghost.style.transform = `scale(${drag.zoom}) translate(${dx / drag.zoom}px, ${dy / drag.zoom}px)`; });
      event.preventDefault();
    }
    function up(event: MouseEvent) {
      const drag = copyDrag.current;
      if (!drag || event.button !== 0) return;
      if (drag.moved && !latest.current.connectionsDisabled) {
        const zoom = getViewport().zoom;
        addCopies(drag.items, (event.clientX - drag.x) / zoom, (event.clientY - drag.y) / zoom);
      }
      clearDrag(); event.preventDefault(); event.stopPropagation();
    }
    window.addEventListener("keydown", keydown);
    window.addEventListener("mousemove", move, true); window.addEventListener("mouseup", up, true); window.addEventListener("blur", clearDrag);
    return () => { window.removeEventListener("keydown", keydown); window.removeEventListener("mousemove", move, true); window.removeEventListener("mouseup", up, true); window.removeEventListener("blur", clearDrag); clearDrag(); };
  }, [getViewport, screenToFlowPosition]);
  const moving = useRef(false);
  const dragPoint = useRef<{ x: number; y: number }>();
  const dragViewport = useRef<Viewport>();
  const nodesRef = useRef<AssetNode[]>([]);
  const model = useMemo(() => referenceCanvasToFlow(props.canvas, props.availableIds, props.imageIds), [props.canvas, props.availableIds, props.imageIds]);
  const [nodes, setNodes] = useNodesState<AssetNode>([]);
  const [edges, setEdges] = useEdgesState<ReferenceFlowEdge>([]);
  const displayedEdges = useMemo(() => {
    const selected = new Set(nodes.filter(node => node.selected).map(node => node.id));
    return edges.map(edge => ({ ...edge, className: selected.has(edge.source) || selected.has(edge.target) ? "reference-edge-related" : undefined }));
  }, [nodes, edges]);
  const edgesRef = useRef<ReferenceFlowEdge[]>([]);
  const connectionSource = useRef<string>();
  const rightConnectionRef = useRef<RightConnection>();
  const suppressContextMenuRef = useRef(false);
  const cutGesture = useRef<CutGesture>();
  const [cutPoints, setCutPoints] = useState<{ x: number; y: number }[]>([]);
  const contextMenuTimer = useRef<ReturnType<typeof setTimeout>>();
  const interactionLayer = useRef<HTMLDivElement>(null);
  const [rightConnection, setRightConnection] = useState<RightConnection>();
  const highlightedNode = useRef<HTMLElement>();
  function clearConnectionHighlight() {
    highlightedNode.current?.classList.remove("reference-connection-valid", "reference-connection-invalid");
    highlightedNode.current = undefined;
  }
  function nodeAtPoint(x: number, y: number) {
    const element = document.elementFromPoint(x, y)?.closest<HTMLElement>(".react-flow__node");
    return element?.closest(".reference-flow-viewport") ? element : null;
  }
  function cardConnection(source: string, target: string): Connection {
    return { source, target, sourceHandle: "image-output", targetHandle: "image-input" };
  }
  function canStartConnection(source: string) {
    return !latest.current.connectionsDisabled
      && latest.current.canvas.items.some(item => item.id === source && (Boolean(item.type) || latest.current.availableIds.has(item.assetId ?? source)));
  }
  function nodeAssetIds(nodeId: string) {
    const item = latest.current.canvas.items.find(entry => entry.id === nodeId);
    if (!item) return [];
    if (!item.type) return latest.current.availableIds.has(item.assetId ?? nodeId) ? [item.assetId ?? nodeId] : [];
    if (item.type === "image-generation" || item.type === "video-generation") return (item.referenceIds ?? []).filter(id => latest.current.availableIds.has(id));
    return [];
  }
  function connectionPoint(node: HTMLElement) {
    const handle = node.querySelector<HTMLElement>(".react-flow__handle.source");
    const rect = handle?.getBoundingClientRect() ?? node.getBoundingClientRect();
    return { clientX: handle ? rect.left + rect.width / 2 : rect.right, clientY: rect.top + rect.height / 2 };
  }
  useEffect(() => {
    function highlight(event: PointerEvent) {
      const source = connectionSource.current ?? rightConnectionRef.current?.source;
      if (!source) return;
      const node = nodeAtPoint(event.clientX, event.clientY);
      clearConnectionHighlight();
      if (!node?.dataset.id) return;
      node.classList.add(validConnection(cardConnection(source, node.dataset.id)) ? "reference-connection-valid" : "reference-connection-invalid");
      highlightedNode.current = node;
    }
    window.addEventListener("pointermove", highlight);
    return () => { window.removeEventListener("pointermove", highlight); clearConnectionHighlight(); };
  }, []);
  useEffect(() => {
    function finishRightConnection(event: PointerEvent) {
      const active = rightConnectionRef.current;
      if (!active) return;
      event.preventDefault();
      const target = nodeAtPoint(event.clientX, event.clientY)?.dataset.id;
      rightConnectionRef.current = undefined;
      setRightConnection(undefined);
      clearConnectionHighlight();
      suppressContextMenuRef.current = true;
      clearTimeout(contextMenuTimer.current);
      contextMenuTimer.current = setTimeout(() => { suppressContextMenuRef.current = false; }, 500);
      const distance = Math.hypot(event.clientX - active.origin.clientX, event.clientY - active.origin.clientY);
      if (target === active.source && distance <= 8) {
        latest.current.onNodeContextMenu(active.source, nodeAssetIds(active.source), event.clientX, event.clientY);
        return;
      }
      if (target) {
        const connection = cardConnection(active.source, target);
        if (validConnection(connection)) connect(connection);
      }
    }
    function moveRightConnection(event: PointerEvent) {
      const active = rightConnectionRef.current;
      if (!active) return;
      event.preventDefault();
      const next = { ...active, point: { clientX: event.clientX, clientY: event.clientY } };
      rightConnectionRef.current = next;
      setRightConnection(next);
    }
    function cancelRightConnection() {
      if (!rightConnectionRef.current) return;
      rightConnectionRef.current = undefined;
      setRightConnection(undefined);
      clearConnectionHighlight();
    }
    function suppressContextMenu(event: MouseEvent) {
      if (!rightConnectionRef.current && !cutGesture.current?.moved && !suppressContextMenuRef.current) return;
      event.preventDefault();
      event.stopPropagation();
      suppressContextMenuRef.current = false;
      clearTimeout(contextMenuTimer.current);
    }
    window.addEventListener("pointermove", moveRightConnection, true);
    window.addEventListener("pointerup", finishRightConnection, true);
    window.addEventListener("pointercancel", cancelRightConnection, true);
    window.addEventListener("contextmenu", suppressContextMenu, true);
    return () => {
      window.removeEventListener("pointermove", moveRightConnection, true);
      window.removeEventListener("pointerup", finishRightConnection, true);
      window.removeEventListener("pointercancel", cancelRightConnection, true);
      window.removeEventListener("contextmenu", suppressContextMenu, true);
      clearTimeout(contextMenuTimer.current);
    };
  }, []);
  useEffect(() => {
    function clearCut() {
      interactionLayer.current?.querySelectorAll(".reference-cut-pending").forEach(element => element.classList.remove("reference-cut-pending"));
      cutGesture.current = undefined;
      setCutPoints([]);
    }
    function moveCut(event: PointerEvent) {
      const gesture = cutGesture.current;
      if (!gesture) return;
      if (latest.current.connectionsDisabled || !(event.buttons & 2)) { clearCut(); return; }
      const point = { x: event.clientX, y: event.clientY };
      if (!gesture.moved && Math.hypot(point.x - gesture.origin.x, point.y - gesture.origin.y) < 5) return;
      gesture.moved = true;
      gesture.points.push(point);
      const rect = interactionLayer.current?.getBoundingClientRect();
      if (rect) setCutPoints(gesture.points.map(p => ({ x: p.x - rect.left, y: p.y - rect.top })));
      interactionLayer.current?.querySelectorAll<SVGPathElement>(".react-flow__edge .react-flow__edge-path").forEach(path => {
        const edge = path.closest<SVGGElement>(".react-flow__edge");
        const id = edge?.dataset.id;
        const matrix = path.getScreenCTM();
        if (!edge || !id || !matrix || gesture.edgeIds.has(id)) return;
        const length = path.getTotalLength();
        const steps = Math.max(1, Math.ceil(length * Math.hypot(matrix.a, matrix.b) / 4));
        let previous = path.getPointAtLength(0).matrixTransform(matrix);
        for (let i = 1; i <= steps; i++) {
          const current = path.getPointAtLength(length * i / steps).matrixTransform(matrix);
          if (canvasSegmentsNear(gesture.last, point, previous, current)) {
            gesture.edgeIds.add(id);
            edge.classList.add("reference-cut-pending");
            break;
          }
          previous = current;
        }
      });
      gesture.last = point;
      event.preventDefault();
    }
    function finishCut(event: PointerEvent) {
      const gesture = cutGesture.current;
      if (!gesture || event.button !== 2) return;
      if (gesture.moved) {
        event.preventDefault();
        suppressContextMenuRef.current = true;
        clearTimeout(contextMenuTimer.current);
        contextMenuTimer.current = setTimeout(() => { suppressContextMenuRef.current = false; }, 500);
        if (!latest.current.connectionsDisabled && gesture.edgeIds.size) {
          const removed = edgesRef.current.filter(edge => gesture.edgeIds.has(edge.id));
          const canvas = latest.current.canvas;
          const items = canvas.items.map(item => {
            let next = item;
            for (const edge of removed.filter(entry => entry.target === item.id)) {
              next = edge.id.startsWith("node:") ? { ...next, inputNodeIds: (next.inputNodeIds ?? []).filter(id => id !== edge.source) } : { ...next, ...removeCanvasReference(next, edge.data?.assetId ?? edge.source) };
            }
            return next;
          });
          latest.current.onChange({ ...canvas, items });
        }
      }
      clearCut();
    }
    const cancel = () => clearCut();
    window.addEventListener("pointermove", moveCut, true);
    window.addEventListener("pointerup", finishCut, true);
    window.addEventListener("pointercancel", cancel, true);
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("pointermove", moveCut, true);
      window.removeEventListener("pointerup", finishCut, true);
      window.removeEventListener("pointercancel", cancel, true);
      window.removeEventListener("blur", cancel);
      interactionLayer.current?.querySelectorAll(".reference-cut-pending").forEach(element => element.classList.remove("reference-cut-pending"));
    };
  }, []);
  useEffect(() => {
    if (dragging.current) return;
    const previous = nodesRef.current;
    const selection = pendingSelection.current;
    pendingSelection.current = undefined;
    const next = model.nodes.map(node => {
      const selected = selection ? selection.includes(node.id) : previous.find(item => item.id === node.id)?.selected;
      return { ...node, selected, data: { ...node.data, content: props.renderCard(node.id, Boolean(selected)) } };
    });
    nodesRef.current = next;
    setNodes(next);
    edgesRef.current = model.edges.map(edge => ({ ...edge, selected: edgesRef.current.find(previous => previous.id === edge.id)?.selected }));
    setEdges(edgesRef.current);
  }, [model, props.renderCard, setEdges, setNodes]);
  useEffect(() => {
    const view = getViewport(), next = props.canvas.view;
    if (Math.abs(view.x - next.x) > .01 || Math.abs(view.y - next.y) > .01 || Math.abs(view.zoom - next.zoom) > .0001) void setViewport(next);
  }, [props.canvas.view, getViewport, setViewport]);
  function commitView(view: Viewport) {
    const current = latest.current.canvas;
    if (Math.abs(current.view.x - view.x) < .01 && Math.abs(current.view.y - view.y) < .01 && Math.abs(current.view.zoom - view.zoom) < .0001) return;
    latest.current.onChange({ ...current, view });
  }
  useEffect(() => {
    const flush = () => {
      if (!dragging.current && !moving.current) return;
      const next = mergeReferenceFlowPositions(latest.current.canvas, nodesRef.current, getViewport());
      dragging.current = false;
      moving.current = false;
      if (JSON.stringify(next) !== JSON.stringify(latest.current.canvas)) latest.current.onChange(next);
    };
    window.addEventListener("aidy:flush-reference-canvas", flush, true);
    window.addEventListener("blur", flush, true);
    window.addEventListener("pagehide", flush, true);
    return () => {
      window.removeEventListener("aidy:flush-reference-canvas", flush, true);
      window.removeEventListener("blur", flush, true);
      window.removeEventListener("pagehide", flush, true);
    };
  }, [getViewport]);
  function changeNodes(changes: NodeChangeset<AssetNode>) {
    const next = changes.applyTo(nodesRef.current).map(node => ({ ...node, data: { ...node.data, content: latest.current.renderCard(node.id, Boolean(node.selected)) } }));
    nodesRef.current = next;
    setNodes(next);
  }
  function validConnection(connection: Connection | ReferenceFlowEdge) {
    const { source, target } = connection;
    if (latest.current.connectionsDisabled || !source || !target || connection.sourceHandle !== "image-output" || connection.targetHandle !== "image-input") return false;
    const from = latest.current.canvas.items.find(item => item.id === source);
    const to = latest.current.canvas.items.find(item => item.id === target);
    if (!from || !to) return false;
    if (from.type || to.type === "text" || to.type === "audio-generation") return canConnectCanvasNodes(latest.current.canvas, source, target);
    return latest.current.imageIds.has(from.assetId ?? source) && (to.type === "image-generation" || to.type === "video-generation") && !(to.referenceIds ?? []).includes(from.assetId ?? source);
  }
  function connect(connection: Connection) {
    if (!validConnection(connection)) return;
    const { source, target } = connection;
    if (!source || !target) return;
    const from = latest.current.canvas.items.find(item => item.id === source)!;
    const nodeReference = Boolean(from.type) || latest.current.canvas.items.find(item => item.id === target)?.type === "text" || latest.current.canvas.items.find(item => item.id === target)?.type === "audio-generation";
    latest.current.onChange({ ...latest.current.canvas, items: latest.current.canvas.items.map(item => item.id !== target ? item : nodeReference ? { ...item, inputNodeIds: [...(item.inputNodeIds ?? []), source] } : { ...item, referenceIds: [...(item.referenceIds ?? []), from.assetId ?? source], referenceNodeIds: from.assetId ? { ...item.referenceNodeIds, [from.assetId]: source } : item.referenceNodeIds }) });
    const edge: ReferenceFlowEdge = { id: `${nodeReference ? "node" : "reference"}:${source}:${target}`, source, sourceHandle: "image-output", target, targetHandle: "image-input", type: "straight", data: { assetId: from.assetId ?? source } };
    edgesRef.current = addEdge<ReferenceFlowEdge>(edge, edgesRef.current);
    setEdges(edgesRef.current);
  }
  function disconnect(edgeId: string) {
    const edge = edgesRef.current.find(entry => entry.id === edgeId);
    if (!edge || latest.current.connectionsDisabled) return;
    latest.current.onChange({ ...latest.current.canvas, items: latest.current.canvas.items.map(item => item.id !== edge.target ? item : edge.id.startsWith("node:") ? { ...item, inputNodeIds: (item.inputNodeIds ?? []).filter(id => id !== edge.source) } : { ...item, ...removeCanvasReference(item, edge.data?.assetId ?? edge.source) }) });
  }
  function changeEdges(changes: EdgeChangeset<ReferenceFlowEdge>) {
    edgesRef.current = changes.applyTo(edgesRef.current);
    setEdges(edgesRef.current);
  }
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      if (event.defaultPrevented || event.isComposing || target?.closest("input, textarea, select, [contenteditable]:not([contenteditable=false]), [role=dialog]") || (target && target !== document.body && !target.closest(".reference-canvas-stage"))) return;
      if (event.key === "Escape") {
        boxSelection.current = undefined; setBoxRect(undefined);
        nodesRef.current = nodesRef.current.map(node => ({ ...node, selected: false, data: { ...node.data, content: latest.current.renderCard(node.id, false) } }));
        setNodes(nodesRef.current);
        edgesRef.current = edgesRef.current.map(edge => ({ ...edge, selected: false })); setEdges(edgesRef.current);
        return;
      }
      if ((event.key !== "Delete" && event.key !== "Backspace") || latest.current.connectionsDisabled) return;
      const ids = new Set(nodesRef.current.filter(node => node.selected).map(node => node.id));
      if (ids.size) {
        event.preventDefault();
        const canvas = latest.current.canvas;
        const hidden = new Set(canvas.hiddenIds ?? []);
        canvas.items.filter(item => ids.has(item.id) && !item.assetId).forEach(item => hidden.add(item.id));
        const items = canvas.items.filter(item => !ids.has(item.id)).map(item => {
          let next = item;
          for (const [reference, source] of Object.entries(item.referenceNodeIds ?? {})) if (ids.has(source)) next = { ...next, ...removeCanvasReference(next, reference) };
          return { ...next, inputNodeIds: next.inputNodeIds?.filter(source => !ids.has(source)) };
        });
        latest.current.onChange({ ...canvas, hiddenIds: [...hidden], items });
        return;
      }
      const selected = edgesRef.current.find(edge => edge.selected);
      if (selected) { event.preventDefault(); disconnect(selected.id); }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
  useEffect(() => {
    function finish() { boxSelection.current = undefined; setBoxRect(undefined); }
    function move(event: PointerEvent) {
      const box = boxSelection.current;
      if (!box) return;
      if (!(event.buttons & 1)) { finish(); return; }
      box.currentX = event.clientX; box.currentY = event.clientY;
      if (!box.moved && Math.hypot(box.currentX - box.x, box.currentY - box.y) < 3) return;
      box.moved = true; suppressBoxClick.current = true;
      const left = Math.min(box.x, box.currentX), top = Math.min(box.y, box.currentY);
      const right = Math.max(box.x, box.currentX), bottom = Math.max(box.y, box.currentY);
      const layer = interactionLayer.current;
      if (!layer) return;
      const bounds = layer.getBoundingClientRect();
      setBoxRect({ left: left - bounds.left, top: top - bounds.top, width: right - left, height: bottom - top });
      const ids = new Set(box.append ? box.initial : []);
      layer.querySelectorAll<HTMLElement>(".react-flow__node[data-id]").forEach(element => {
        const rect = element.getBoundingClientRect();
        if (rect.left <= right && rect.right >= left && rect.top <= bottom && rect.bottom >= top && element.dataset.id) ids.add(element.dataset.id);
      });
      nodesRef.current = nodesRef.current.map(node => ({ ...node, selected: ids.has(node.id), data: { ...node.data, content: latest.current.renderCard(node.id, ids.has(node.id)) } }));
      setNodes(nodesRef.current);
      event.preventDefault();
    }
    function up(event: PointerEvent) { if (event.button === 0 && boxSelection.current) finish(); }
    window.addEventListener("pointermove", move, true); window.addEventListener("pointerup", up, true); window.addEventListener("blur", finish);
    return () => { window.removeEventListener("pointermove", move, true); window.removeEventListener("pointerup", up, true); window.removeEventListener("blur", finish); };
  }, []);
  const lineRect = interactionLayer.current?.getBoundingClientRect();
  const rightLine = rightConnection && lineRect ? (() => {
    const start = { x: rightConnection.start.clientX - lineRect.left, y: rightConnection.start.clientY - lineRect.top };
    const end = { x: rightConnection.point.clientX - lineRect.left, y: rightConnection.point.clientY - lineRect.top };
    return { path: `M ${start.x} ${start.y} L ${end.x} ${end.y}`, end };
  })() : undefined;
  return <div ref={interactionLayer} className="reference-flow-interaction-layer" onPointerDownCapture={event => {
    const target = event.target as HTMLElement;
    suppressBoxClick.current = false;
    if (event.button !== 0 || !event.ctrlKey || event.altKey || !target.classList.contains("react-flow__pane")) return;
    boxSelection.current = { x: event.clientX, y: event.clientY, currentX: event.clientX, currentY: event.clientY, initial: new Set(nodesRef.current.filter(node => node.selected).map(node => node.id)), append: event.shiftKey, moved: false };
    edgesRef.current = edgesRef.current.map(edge => ({ ...edge, selected: false })); setEdges(edgesRef.current);
    event.preventDefault(); event.stopPropagation();
  }} onClickCapture={event => {
    if (suppressBoxClick.current) { suppressBoxClick.current = false; event.preventDefault(); event.stopPropagation(); }
  }} onMouseDownCapture={event => {
    if (event.button === 0 && event.ctrlKey && (event.target as HTMLElement).classList.contains("react-flow__pane")) { event.preventDefault(); event.stopPropagation(); return; }
    if (event.button === 0 && event.altKey && !latest.current.connectionsDisabled) {
      const target = event.target as HTMLElement;
      const element = target.closest<HTMLElement>(".react-flow__node");
      if (!element?.dataset.id || target.closest("input, textarea, select, [contenteditable]:not([contenteditable=false]), .nodrag, .react-flow__handle")) return;
      const clicked = nodesRef.current.find(node => node.id === element.dataset.id);
      const ids = new Set(clicked?.selected ? nodesRef.current.filter(node => node.selected).map(node => node.id) : [element.dataset.id]);
      const items = latest.current.canvas.items.filter(item => ids.has(item.id));
      if (!items.length) return;
      const zoom = getViewport().zoom;
      const ghosts = Array.from(interactionLayer.current?.querySelectorAll<HTMLElement>(".react-flow__node") ?? []).filter(node => ids.has(node.dataset.id ?? "")).map(node => {
        const rect = node.getBoundingClientRect(), ghost = node.cloneNode(true) as HTMLElement;
        ghost.dataset.copyGhost = "true";
        Object.assign(ghost.style, { position: "fixed", left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width / zoom}px`, height: `${rect.height / zoom}px`, transform: `scale(${zoom})`, transformOrigin: "top left", opacity: "0.65", pointerEvents: "none", zIndex: "9999", visibility: "hidden" });
        document.body.appendChild(ghost); return ghost;
      });
      copyDrag.current = { x: event.clientX, y: event.clientY, zoom, items: structuredClone(items), ghosts, moved: false };
      event.preventDefault(); event.stopPropagation(); return;
    }
    if (event.button !== 2) return;
    const element = (event.target as HTMLElement).closest<HTMLElement>(".react-flow__node");
    const source = element?.dataset.id;
    if (!element || !source) {
      if (!latest.current.connectionsDisabled && (event.target as Element).closest(".react-flow")) {
        const point = { x: event.clientX, y: event.clientY };
        cutGesture.current = { origin: point, last: point, points: [point], edgeIds: new Set(), moved: false };
      }
      return;
    }
    if (!canStartConnection(source)) return;
    event.preventDefault();
    event.stopPropagation();
    const point = { clientX: event.clientX, clientY: event.clientY };
    const active = { source, start: connectionPoint(element), origin: point, point };
    rightConnectionRef.current = active;
    setRightConnection(active);
  }}>
    <ReactFlow<AssetNode, ReferenceFlowEdge>
    nodes={nodes} edges={displayedEdges} nodeTypes={nodeTypes} onNodesChange={changeNodes} onEdgesChange={changeEdges} onConnect={connect} isValidConnection={validConnection} connectOnClick={false} defaultViewport={model.viewport}
    onConnectStart={(_event, params) => { connectionSource.current = params.handleType === "source" && params.handleId === "image-output" ? params.nodeId ?? undefined : undefined; }}
    onConnectEnd={(event, state) => {
      const source = connectionSource.current;
      connectionSource.current = undefined;
      clearConnectionHighlight();
      if (!source || state.isValid || event.type === "touchcancel") return;
      const point = "changedTouches" in event ? event.changedTouches[0] : event;
      const target = point && nodeAtPoint(point.clientX, point.clientY)?.dataset.id;
      if (!target) return;
      const connection = cardConnection(source, target);
      if (validConnection(connection)) connect(connection);
    }}
    minZoom={.01} maxZoom={64} nodesDraggable={!props.disabled} nodesConnectable={!props.connectionsDisabled} edgesFocusable={!props.connectionsDisabled} deleteKeyCode={null}
    defaultEdgeOptions={{ type: "straight", style: { stroke: "#878bb6", strokeWidth: 2 }, selectable: true }} connectionLineType={ConnectionLineType.Straight} connectionLineStyle={{ stroke: "#aeb2ff", strokeWidth: 2 }}
    panOnDrag={[0, 1]} selectionKeyCode="Shift" multiSelectionKeyCode={["Shift", "Control", "Meta"]}
    onMoveStart={event => { if (event) moving.current = true; }}
    onMoveEnd={(event, view) => { if (!event || !moving.current) return; moving.current = false; commitView(view); }}
    onNodeDragStart={event => {
      dragging.current = true;
      dragViewport.current = getViewport();
      if ("clientX" in event) dragPoint.current = { x: event.clientX, y: event.clientY };
    }}
    onNodeDrag={event => {
      if ("clientX" in event) dragPoint.current = { x: event.clientX, y: event.clientY };
    }}
    onNodeDragStop={(event, node, moved) => {
      if (!dragging.current) return;
      dragging.current = false;
      const point = "clientX" in event ? { x: event.clientX, y: event.clientY } : dragPoint.current;
      const restoreViewport = dragViewport.current;
      dragPoint.current = undefined;
      dragViewport.current = undefined;
      if (point && latest.current.onDropReference(node.id, point.x, point.y)) {
        const restored = model.nodes.map(item => ({ ...item, data: { ...item.data, content: latest.current.renderCard(item.id, false) } }));
        requestAnimationFrame(() => {
          moving.current = false;
          nodesRef.current = restored;
          setNodes(restored);
          if (restoreViewport) void setViewport(restoreViewport);
        });
        return;
      }
      const changed = moved.length ? moved : [node];
      latest.current.onChange(mergeReferenceFlowPositions(latest.current.canvas, changed as ReferenceFlowNode[], getViewport()));
    }}
    onNodeContextMenu={(event, node) => {
      if (rightConnectionRef.current || suppressContextMenuRef.current) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      event.preventDefault();
      latest.current.onNodeContextMenu(node.id, nodeAssetIds(node.id), event.clientX, event.clientY);
    }}
    onPaneContextMenu={event => {
      event.preventDefault();
      latest.current.onEmptyContextMenu(event.clientX, event.clientY);
    }}
    proOptions={{ hideAttribution: true }}
    ><Background gap={18} size={1} color="#555" /></ReactFlow>
    {boxRect && <div className="reference-box-selection" style={boxRect} aria-hidden="true" />}
    {cutPoints.length > 1 && <svg className="reference-cut-overlay" aria-hidden="true"><polyline points={cutPoints.map(point => `${point.x},${point.y}`).join(" ")} /></svg>}
    {rightLine && <svg className="reference-right-connection-overlay" aria-hidden="true"><path d={rightLine.path} /><circle cx={rightLine.end.x} cy={rightLine.end.y} r="4" /></svg>}
  </div>;
}

export function ReferenceFlowCanvas(props: Props) {
  return <ReactFlowProvider><FlowView {...props} /></ReactFlowProvider>;
}
