import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { chapterDocumentLabel, type ChapterDocumentKind } from "./chapterDocument";

export type ChapterExportMenuPosition = { x: number; y: number; kind: ChapterDocumentKind };
export function ChapterExportMenu({ position, onClose, onDocument, busy }: {
  position: ChapterExportMenuPosition;
  onClose: () => void;
  onDocument: (kind: ChapterDocumentKind) => void;
  busy: boolean;
}) {
  const menuRef = useRef<HTMLDivElement>(null);
  const returnFocus = useRef(document.activeElement as HTMLElement | null);
  useEffect(() => {
    menuRef.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    return () => { if (returnFocus.current?.isConnected) returnFocus.current.focus({ preventScroll: true }); };
  }, []);
  const choose = (action: () => void) => { onClose(); action(); };
  return createPortal(<div className="asset-context-menu-backdrop" onMouseDown={onClose} onContextMenu={event => { event.preventDefault(); onClose(); }}>
    <div ref={menuRef} className="asset-context-menu chapter-export-menu" role="menu" aria-label="文档导出菜单"
      style={{ left: Math.max(8, Math.min(position.x, window.innerWidth - 250)), top: Math.max(8, Math.min(position.y, window.innerHeight - 62)) }}
      onMouseDown={event => event.stopPropagation()} onKeyDown={event => {
        if (event.key === "Escape" || event.key === "Tab") { event.preventDefault(); onClose(); }
        if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
          event.preventDefault();
          const items = [...menuRef.current!.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
          const current = items.indexOf(document.activeElement as HTMLButtonElement);
          const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : (current + (event.key === "ArrowUp" ? -1 : 1) + items.length) % items.length;
          items[next]?.focus();
        }
      }}>
      <button type="button" role="menuitem" disabled={busy} onClick={() => choose(() => onDocument(position.kind))}>导出全部{chapterDocumentLabel(position.kind)}（Word）</button>
    </div>
  </div>, document.body);
}
