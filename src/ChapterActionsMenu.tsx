import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

export type ChapterActionsMenuPosition = { nodeId: string; x: number; y: number };

// 章节卡片菜单：右键或卡片上的“…”按钮都走这里。
// 删除在菜单内就地确认（不弹系统对话框），并说明关联数据不会丢失。
export function ChapterActionsMenu({ position, title, locked, onClose, onRename, onInsert, onDelete }: {
  position: ChapterActionsMenuPosition;
  title: string;
  locked: boolean;
  onClose: () => void;
  onRename: (nodeId: string) => void;
  onInsert: (nodeId: string) => void;
  onDelete: (nodeId: string) => void;
}) {
  const menuRef = useRef<HTMLDivElement>(null);
  const returnFocus = useRef(document.activeElement as HTMLElement | null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  useEffect(() => {
    const selector = confirmDelete ? ".chapter-actions-menu-confirm button:not(:disabled)" : "button:not(:disabled)";
    menuRef.current?.querySelector<HTMLButtonElement>(selector)?.focus();
  }, [confirmDelete]);
  useEffect(() => () => { if (returnFocus.current?.isConnected && (document.activeElement === document.body || menuRef.current?.contains(document.activeElement))) returnFocus.current.focus({ preventScroll: true }); }, []);
  const choose = (action: () => void) => { onClose(); action(); };
  return createPortal(<div className="asset-context-menu-backdrop" role="presentation"
    onMouseDown={onClose} onContextMenu={event => { event.preventDefault(); onClose(); }}>
    <div ref={menuRef} className="asset-context-menu chapter-actions-menu" role={confirmDelete ? "group" : "menu"}
      aria-label={confirmDelete ? "确认删除章节" : "章节操作"}
      style={{ left: Math.max(8, Math.min(position.x, window.innerWidth - 226)), top: Math.max(8, Math.min(position.y, window.innerHeight - (confirmDelete ? 170 : 125))) }}
      onMouseDown={event => event.stopPropagation()} onKeyDown={event => {
        if (event.key === "Escape") { event.preventDefault(); if (confirmDelete) setConfirmDelete(false); else onClose(); return; }
        if (event.key === "Tab") { onClose(); return; }
        if (confirmDelete || !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        const items = [...menuRef.current!.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
        const current = items.indexOf(document.activeElement as HTMLButtonElement);
        const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : (current + (event.key === "ArrowUp" ? -1 : 1) + items.length) % items.length;
        items[next]?.focus();
      }}>
      {confirmDelete
        ? <><p>确定删除“{title}”吗？<small>章节大纲、正文和脚本将被删除，此操作无法撤销。章节时间线与素材会保留，时间线将成为独立时间线。</small></p>
          <div className="chapter-actions-menu-confirm"><button type="button" onClick={() => setConfirmDelete(false)}>取消</button><button type="button" className="danger" onClick={() => choose(() => onDelete(position.nodeId))}>确认删除</button></div></>
        : <><button type="button" role="menuitem" disabled={locked} onClick={() => choose(() => onRename(position.nodeId))}><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><path d="M4 20h4L19 9a2.5 2.5 0 0 0-4-4L4 16v4Z" /><path d="m14 6 4 4" /></svg>重命名</button>
          <button type="button" role="menuitem" disabled={locked} onClick={() => choose(() => onInsert(position.nodeId))}><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>在下方新增章节</button>
          <span className="asset-context-menu-divider" role="separator" />
          <button type="button" role="menuitem" className="danger" disabled={locked} onClick={() => setConfirmDelete(true)}><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><path d="M4 7h16M9 7V5h6v2M6 7l1 13h10l1-13" /></svg>删除章节</button></>
      }
    </div>
  </div>, document.body);
}
