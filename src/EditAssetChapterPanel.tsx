import { useEffect, useMemo, useRef, useState } from "react";
import type { AssetChapterAssignment } from "./editAssetChapters";
import type { EditAssetTreeGroup, EditAssetTreeRow } from "./editAssetTree";
import { parentOf } from "./editAssetTree";
import { ChapterListSearch, matchesChapterSearch } from "./ChapterListSearch";
import "./editAssetChapters.css";
import "./editTimelineSwitcher.css";

const EXPANDED_KEY = "ai-director-edit-asset-tree-expanded";
const DEFAULT_EXPANDED = ["library", "chapters"];

function readExpanded(): Set<string> {
  try {
    const stored = localStorage.getItem(EXPANDED_KEY);
    if (stored === null) return new Set(DEFAULT_EXPANDED);
    const parsed: unknown = JSON.parse(stored);
    return new Set(Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : DEFAULT_EXPANDED);
  } catch { return new Set(DEFAULT_EXPANDED); }
}

export function EditAssetChapterSidebar({ groups, value, onSelect, collapsed, width, onWidth }: {
  groups: EditAssetTreeGroup[]; value: string; onSelect: (id: string) => void;
  collapsed: boolean;
  width: number; onWidth: (width: number) => void;
}) {
  const drag = useRef<{ pointerId: number; x: number; width: number }>();
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<Set<string>>(readExpanded);
  const list = useRef<HTMLDivElement>(null);

  // 选中项变化时自动展开到它，用户不用自己逐层点开。
  useEffect(() => {
    const ancestors: string[] = [];
    for (let parent = parentOf(value); parent; parent = parentOf(parent)) ancestors.push(parent);
    if (!ancestors.length) return;
    setExpanded(current => ancestors.every(id => current.has(id)) ? current : new Set([...current, ...ancestors]));
  }, [value]);

  useEffect(() => {
    try { localStorage.setItem(EXPANDED_KEY, JSON.stringify([...expanded])); } catch { /* 存储不可用时忽略 */ }
  }, [expanded]);

  const searching = query.trim().length > 0;

  // 搜索命中的行与其祖先都保留；搜索时临时展开，清空后恢复原状。
  const visible = useMemo(() => groups.map(group => {
    if (!searching) return group;
    const matched = group.rows.filter(item => matchesChapterSearch(item.label, query));
    const parents = new Set(matched.map(item => parentOf(item.id)).filter((id): id is string => Boolean(id)));
    return {
      ...group,
      rows: group.rows.filter(item => matched.some(hit => hit.id === item.id) || parents.has(item.id)),
    };
  }), [groups, query, searching]);

  const isOpen = (id: string) => searching || expanded.has(id);
  const toggle = (id: string) => setExpanded(current => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const search = (next: string) => { setQuery(next); if (list.current) list.current.scrollTop = 0; };

  // 键盘导航用的扁平列表：只包含当前真正可见的分组标题与行。
  const flat = useMemo(() => visible.flatMap(group => {
    const open = isOpen(group.id);
    return [
      { id: group.selectId, label: group.label, hasChildren: group.rows.length > 0, expanded: open },
      ...(open ? group.rows.filter(item => item.depth === 2 || isOpen(parentOf(item.id) ?? "")).map(item => ({
        id: item.id, label: item.label, hasChildren: item.hasChildren, expanded: isOpen(item.id),
      })) : []),
    ];
  }), [visible, searching, expanded]);

  const select = (id: string) => onSelect(id);
  // 点父节点同时展开它：选中与展开分离，但选中父节点时用户通常想继续往下看。
  const activate = (id: string, hasChildren: boolean) => {
    onSelect(id);
    if (hasChildren) setExpanded(current => current.has(id) ? current : new Set([...current, id]));
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!["ArrowDown", "ArrowUp", "ArrowRight", "ArrowLeft", "Home", "End"].includes(event.key)) return;
    const index = flat.findIndex(item => item.id === value);
    if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      const target = event.key === "Home" ? flat[0] : flat[flat.length - 1];
      if (target) select(target.id);
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const next = flat[Math.max(0, Math.min(flat.length - 1, index + (event.key === "ArrowDown" ? 1 : -1)))];
      if (next) select(next.id);
      return;
    }
    const current = flat.find(item => item.id === value);
    if (!current) return;
    event.preventDefault();
    if (event.key === "ArrowRight") {
      if (!current.hasChildren) return;
      if (!current.expanded) { toggle(value); return; }
      const next = flat[flat.indexOf(current) + 1];
      if (next) select(next.id);
      return;
    }
    if (current.hasChildren && current.expanded) { toggle(value); return; }
    const parent = parentOf(value);
    if (parent) select(parent);
  };

  const renderRow = (item: EditAssetTreeRow) => {
    const open = isOpen(item.id);
    return <div key={item.id} className="edit-asset-tree-row" style={{ paddingLeft: 2 + (item.depth === 2 ? 8 : 20) }} data-depth={item.depth}>
      {item.hasChildren
        ? <button type="button" className="edit-asset-tree-twisty" aria-label={`${open ? "收起" : "展开"}${item.label}`} aria-expanded={open} tabIndex={-1} onClick={() => toggle(item.id)}>{open ? "▾" : "▸"}</button>
        : <span className="edit-asset-tree-twisty" aria-hidden="true" />}
      <button type="button" className="edit-asset-tree-label" data-edit-asset-node={item.id} aria-current={value === item.id ? "true" : undefined} title={`${item.label} · ${item.count} 项素材`} onClick={() => activate(item.id, item.hasChildren)}>
        <span>{item.label}</span><small>{item.count}</small>
      </button>
    </div>;
  };

  const shown = searching ? visible.filter(group => group.rows.length || matchesChapterSearch(group.label, query)) : visible;

  // 二级行按“分类”与“跨分类标记”分成两段，标记段前加分隔线，避免被当成分类相加。
  const renderLevel2 = (group: EditAssetTreeGroup) => {
    const rows = group.rows.filter(item => item.depth === 2);
    const categories = rows.filter(item => !item.marker);
    const markers = rows.filter(item => item.marker);
    return [...categories.map(item => <div key={item.id}>
      {renderRow(item)}
      {isOpen(item.id) && group.rows.filter(child => child.depth === 3 && parentOf(child.id) === item.id).map(renderRow)}
    </div>), ...(markers.length ? [
      <div key={`${group.id}:markers`} className="edit-asset-tree-divider" role="separator" aria-label="跨分类标记" />,
      ...markers.map(item => <div key={item.id}>{renderRow(item)}</div>),
    ] : [])];
  };

  return <>
    <nav className={`edit-chapter-sidebar${collapsed ? " collapsed" : ""}`} aria-label="素材目录" style={{ width: collapsed ? 0 : width }}>
      {!collapsed && <header><ChapterListSearch label="搜索素材目录" value={query} onChange={search} placeholder="搜索分类或章节" /></header>}
      {!collapsed && <>
        <div ref={list} className="edit-chapter-list edit-asset-tree chapter-themed-scroll" aria-label="素材目录" onKeyDown={onKeyDown}>
          {shown.map(group => (
            <div key={group.id} className="edit-asset-tree-group">
              <div className="edit-asset-tree-group-head">
                <button type="button" className="edit-asset-tree-twisty" aria-label={`${isOpen(group.id) ? "收起" : "展开"}${group.label}`} aria-expanded={isOpen(group.id)} onClick={() => toggle(group.id)}>{isOpen(group.id) ? "▾" : "▸"}</button>
                <button type="button" className="edit-asset-tree-group-title" data-edit-asset-group={group.id} aria-current={value === group.selectId ? "true" : undefined} title={`${group.label} · ${group.count} 项素材${group.id === "chapters" ? "（同一素材可属于多个章节）" : ""}`} onClick={() => activate(group.selectId, group.rows.length > 0)}>
                  <span>{group.label}</span><small>{group.count}</small>
                </button>
              </div>
              {isOpen(group.id) && renderLevel2(group)}
            </div>
          ))}
          {!shown.length && <p className="edit-chapter-search-empty" role="status">未找到相关分类或章节</p>}
        </div>
      </>}
    </nav>
    {!collapsed && <div className="edit-chapter-splitter" role="separator" aria-label="调整素材目录栏宽度" aria-orientation="vertical" aria-valuenow={width} aria-valuemin={120} aria-valuemax={240} tabIndex={0}
      onPointerDown={event => { if (event.button !== 0) return; drag.current = { pointerId: event.pointerId, x: event.clientX, width }; event.currentTarget.setPointerCapture(event.pointerId); event.preventDefault(); }}
      onPointerMove={event => { if (drag.current?.pointerId === event.pointerId) onWidth(drag.current.width + event.clientX - drag.current.x); }}
      onPointerUp={() => { drag.current = undefined; }} onPointerCancel={() => { drag.current = undefined; }}
      onKeyDown={event => { if (event.key === "ArrowLeft" || event.key === "ArrowRight") { event.preventDefault(); onWidth(width + (event.key === "ArrowLeft" ? -10 : 10)); } }} onDoubleClick={() => onWidth(170)} />}
  </>;
}

export function EditAssetChapterDialog({ name, initial, chapters, onSave, onClose }: {
  name: string; initial: AssetChapterAssignment; chapters: { id: string; title: string }[];
  onSave: (value: AssetChapterAssignment | undefined) => Promise<void>; onClose: () => void;
}) {
  const [draft, setDraft] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => { const previous = document.activeElement as HTMLElement | null; root.current?.focus(); return () => previous?.focus(); }, []);
  const save = async (value: AssetChapterAssignment | undefined) => {
    setBusy(true); setError("");
    try { await onSave(value); onClose(); } catch (reason) { setError(String(reason)); } finally { setBusy(false); }
  };
  return <div className="edit-chapter-dialog-backdrop" onMouseDown={event => { if (event.target === event.currentTarget && !busy) onClose(); }}>
    <div className="edit-chapter-dialog" ref={root} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="edit-chapter-dialog-title" onKeyDown={event => {
      event.stopPropagation(); if (event.key === "Escape" && !busy) onClose();
      if (event.key === "Tab") { const items = [...event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled)')];
        if (event.shiftKey && (document.activeElement === items[0] || document.activeElement === root.current)) { event.preventDefault(); items[items.length - 1]?.focus(); }
        else if (!event.shiftKey && document.activeElement === items[items.length - 1]) { event.preventDefault(); items[0]?.focus(); }
      }
    }}>
      <h2 id="edit-chapter-dialog-title">素材章节归属</h2><p>{name}</p>
      <p>可关联多个章节；设为公共素材后，也可供各章共用。</p>
      <label><input type="checkbox" checked={draft.isPublic} disabled={busy} onChange={event => setDraft({ ...draft, isPublic: event.target.checked })} />设为公共素材</label>
      <div className="edit-chapter-assignments">{chapters.map(chapter => <label key={chapter.id}><input type="checkbox" checked={draft.chapterIds.includes(chapter.id)} disabled={busy} onChange={event => setDraft({ ...draft, chapterIds: event.target.checked ? [...draft.chapterIds, chapter.id] : draft.chapterIds.filter(id => id !== chapter.id) })} /><span>{chapter.title}</span></label>)}</div>
      <p>取消所有章节且不设为公共素材，会放入“未归属”。</p>{error && <p role="alert">{error}</p>}
      <footer><button type="button" disabled={busy} onClick={() => void save(undefined)}>恢复自动归属</button><button type="button" disabled={busy} onClick={onClose}>取消</button><button type="button" className="primary-button" disabled={busy} onClick={() => void save(draft)}>{busy ? "保存中…" : "保存"}</button></footer>
    </div>
  </div>;
}
