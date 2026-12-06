import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChapterListSearch, matchesChapterSearch } from "./ChapterListSearch";
import "./editTimelineSwitcher.css";

type TimelineOption = { id: string; name: string; chapterId?: string };

export function EditTimelineSwitcher({ timelines, value, onChange }: {
  timelines: TimelineOption[]; value: string; onChange: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [activeId, setActiveId] = useState(value);
  const [query, setQuery] = useState("");
  const [position, setPosition] = useState<{ left: number; top?: number; bottom?: number; width: number; maxHeight: number }>({ left: 0, top: 0, width: 320, maxHeight: 360 });
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const listId = useId();
  const options = [...timelines.filter(item => item.chapterId), ...timelines.filter(item => !item.chapterId)].filter(item => matchesChapterSearch(item.name, query));
  const selected = timelines.find(item => item.id === value);
  const index = Math.max(0, options.findIndex(item => item.id === activeId));
  const optionId = (id: string) => `${listId}-${encodeURIComponent(id)}`;
  const close = () => setOpen(false);
  const show = () => { setQuery(""); setActiveId(value); setOpen(true); };
  const choose = (id: string) => { close(); trigger.current?.focus({ preventScroll: true }); onChange(id); };
  const changeQuery = (next: string) => {
    setQuery(next);
    const matches = timelines.filter(item => matchesChapterSearch(item.name, next));
    setActiveId(matches.find(item => item.id === value)?.id ?? matches.find(item => item.chapterId)?.id ?? matches[0]?.id ?? "");
    if (list.current) list.current.scrollTop = 0;
  };
  const activeOptionId = options.some(item => item.id === activeId) ? optionId(activeId) : undefined;

  useLayoutEffect(() => {
    if (!open) return;
    const positionMenu = () => {
      const rect = trigger.current?.getBoundingClientRect();
      if (!rect) return;
      const margin = 8, gap = 6;
      const below = Math.max(0, window.innerHeight - rect.bottom - margin - gap);
      const above = Math.max(0, rect.top - margin - gap);
      const upwards = below < 240 && above > below;
      const maxHeight = Math.min(360, upwards ? above : below);
      const width = Math.min(Math.max(rect.width, 320), window.innerWidth - margin * 2);
      const left = Math.max(margin, Math.min(rect.left, window.innerWidth - width - margin));
      const next = { left, width, maxHeight, top: upwards ? undefined : rect.bottom + gap, bottom: upwards ? window.innerHeight - rect.top + gap : undefined };
      setPosition(previous => previous.left === next.left && previous.width === next.width && previous.maxHeight === next.maxHeight
        && previous.top === next.top && previous.bottom === next.bottom ? previous : next);
    };
    positionMenu();
    window.addEventListener("resize", positionMenu);
    const onScroll = (event: Event) => { if (!menu.current?.contains(event.target as Node)) positionMenu(); };
    window.addEventListener("scroll", onScroll, true);
    return () => { window.removeEventListener("resize", positionMenu); window.removeEventListener("scroll", onScroll, true); };
  });

  useLayoutEffect(() => {
    if (!open || !list.current) return;
    const item = document.getElementById(optionId(activeId));
    if (!item) return;
    const viewport = list.current;
    const bounds = item.getBoundingClientRect(), rect = viewport.getBoundingClientRect();
    if (bounds.top < rect.top + 4) viewport.scrollTop -= rect.top + 4 - bounds.top;
    else if (bounds.bottom > rect.bottom - 4) viewport.scrollTop += bounds.bottom - rect.bottom + 4;
  }, [open, activeId, position, query]);

  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      const target = event.target as Node;
      if (!trigger.current?.contains(target) && !menu.current?.contains(target)) close();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => { document.removeEventListener("pointerdown", outside); document.removeEventListener("focusin", outside); };
  }, [open]);

  return <div className="edit-chapter-switcher"><span>切换章节</span>
    <button ref={trigger} type="button" role="combobox" aria-label="切换章节时间线" aria-haspopup="listbox" aria-expanded={open}
      aria-controls={open ? listId : undefined} aria-activedescendant={open ? activeOptionId : undefined}
      data-value={value} title={selected?.name} className="edit-timeline-select" onClick={() => open ? close() : show()}
      onKeyDown={event => {
        event.stopPropagation();
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Tab") { close(); return; }
        if (event.key === "Escape") { if (open) event.preventDefault(); close(); return; }
        if (["Enter", " "].includes(event.key)) {
          event.preventDefault(); if (open) { if (options[index]) choose(options[index].id); } else show(); return;
        }
        if (["ArrowDown", "ArrowUp", "Home", "End", "PageDown", "PageUp"].includes(event.key)) {
          event.preventDefault();
          if (!open) { show(); return; }
          const next = event.key === "Home" ? 0 : event.key === "End" ? options.length - 1
            : Math.max(0, Math.min(options.length - 1, index + ({ ArrowDown: 1, ArrowUp: -1, PageDown: 8, PageUp: -8 }[event.key] ?? 0)));
          if (options[next]) setActiveId(options[next].id);
        } else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
          event.preventDefault();
          changeQuery((open ? query : "") + event.key);
          setOpen(true);
        }
      }}><span>{selected?.name ?? "选择时间线"}</span><svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="m3 4.5 3 3 3-3" stroke="currentColor" strokeWidth="1.5" /></svg></button>
    {open && createPortal(<div ref={menu} className="edit-timeline-menu" style={position}>
      <ChapterListSearch label="搜索章节时间线" value={query} onChange={changeQuery} autoFocus listId={listId} activeId={activeOptionId}
        onKeyDown={event => {
          if (event.key === "Escape") { event.preventDefault(); close(); trigger.current?.focus({ preventScroll: true }); }
          else if (event.key === "Tab") close();
          else if (event.key === "Enter") { event.preventDefault(); if (options[index]) choose(options[index].id); }
          else if (["ArrowDown", "ArrowUp", "PageDown", "PageUp"].includes(event.key)) {
            event.preventDefault();
            const next = Math.max(0, Math.min(options.length - 1, index + ({ ArrowDown: 1, ArrowUp: -1, PageDown: 8, PageUp: -8 }[event.key] ?? 0)));
            if (options[next]) setActiveId(options[next].id);
          }
        }} />
      <div ref={list} id={listId} className="edit-timeline-options chapter-themed-scroll" role="listbox" aria-label="章节时间线列表"
        onMouseDown={event => event.preventDefault()}>
      {[{ label: "章节时间线", entries: options.filter(item => item.chapterId) }, { label: "独立时间线", entries: options.filter(item => !item.chapterId) }].filter(group => group.entries.length).map(group =>
        <div role="group" aria-label={group.label} key={group.label}><div className="edit-timeline-option-heading" aria-hidden="true">{group.label}</div>{group.entries.map(item =>
          <div key={item.id} id={optionId(item.id)} role="option" aria-selected={value === item.id} data-value={item.id}
            className={`edit-timeline-option${activeId === item.id ? " active" : ""}`} title={item.name}
            onClick={() => choose(item.id)}><span>{item.name}</span><span className="edit-timeline-option-check" aria-hidden="true">{value === item.id ? "✓" : ""}</span></div>)}</div>)}
      {!options.length && <p className="edit-chapter-search-empty" role="status">未找到相关章节</p>}
      </div>
    </div>, document.body)}
  </div>;
}
