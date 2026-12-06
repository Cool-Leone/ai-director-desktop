import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

type Category = { id: string; label: string; filters?: ReactNode; summary?: string; onReset?: () => void };

export function MediaLibraryCategories({ categories, selected, onSelect }: {
  categories: Category[];
  selected: string;
  onSelect: (id: string) => void;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const anchor = useRef<HTMLElement | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const active = categories.find(category => category.id === open);
  const close = (restoreFocus = false) => {
    setOpen(null);
    if (restoreFocus && anchor.current?.isConnected) anchor.current.focus({ preventScroll: true });
  };
  const show = (category: Category, element: HTMLElement) => {
    anchor.current = element;
    onSelect(category.id);
    setOpen(category.id);
  };

  useEffect(() => { if (open && open !== selected) setOpen(null); }, [selected, open]);
  useLayoutEffect(() => {
    if (!active || !panel.current || !anchor.current) return;
    const menu = panel.current;
    const rect = menu.getBoundingClientRect();
    const source = anchor.current.getBoundingClientRect();
    const scale = rect.width / menu.offsetWidth || 1;
    menu.style.left = `${Math.max(8, Math.min(source.left, window.innerWidth - rect.width - 8)) / scale}px`;
    const below = source.bottom + 5;
    menu.style.top = `${Math.max(8, Math.min(below + rect.height <= window.innerHeight - 8 ? below : source.top - rect.height - 5, window.innerHeight - rect.height - 8)) / scale}px`;
    menu.querySelector<HTMLElement>('.media-category-tabs button, .media-import-button')?.focus({ preventScroll: true });
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!panel.current?.contains(event.target as Node) && !anchor.current?.contains(event.target as Node)) setOpen(null);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(true); }
    };
    const dismiss = () => setOpen(null);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape, true);
    window.addEventListener("resize", dismiss);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape, true);
      window.removeEventListener("resize", dismiss);
    };
  }, [open]);

  return <>
    <div className="media-category-tabs" role="group" aria-label="素材分类筛选">
      {categories.map(category => <span key={category.id} className={`media-category-control${selected === category.id ? " active" : ""}`}>
        <button type="button" className={selected === category.id ? "active" : ""} aria-label={category.label} aria-pressed={selected === category.id}
          title={category.summary ? `${category.label} · ${category.summary}` : category.filters ? `${category.label} · 右键打开筛选或操作` : undefined}
          onClick={() => { close(); onSelect(category.id); }}
          onContextMenu={event => { if (category.filters) { event.preventDefault(); show(category, event.currentTarget); } }}
          onKeyDown={event => { if (category.filters && event.key === "ArrowDown") { event.preventDefault(); show(category, event.currentTarget); } }}>
          {category.label}{category.summary && <span className="media-category-filter-dot" aria-label="已筛选" />}
        </button>
        {selected === category.id && category.filters && <button type="button" className="media-category-filter-trigger active" aria-label={`打开${category.label}筛选`} aria-haspopup="dialog" aria-expanded={open === category.id}
          onClick={event => open === category.id ? close(true) : show(category, event.currentTarget)}
          onContextMenu={event => { event.preventDefault(); show(category, event.currentTarget); }}>
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="m2 4 3 3 3-3" fill="none" stroke="currentColor" strokeWidth="1.2" /></svg>
        </button>}
      </span>)}
    </div>
    {active?.filters && createPortal(<div ref={panel} className="media-category-filter-popover" role="dialog" aria-label={`${active.label}筛选`} onContextMenu={event => event.preventDefault()}>
      <div className="media-category-filter-heading"><strong>{active.label}{active.onReset ? "筛选" : "操作"}</strong><button type="button" aria-label="关闭分类筛选" onClick={() => close(true)}>×</button></div>
      {active.filters}
      {active.onReset && <button type="button" className="media-category-filter-reset" onClick={active.onReset}>重置筛选</button>}
    </div>, document.body)}
  </>;
}
