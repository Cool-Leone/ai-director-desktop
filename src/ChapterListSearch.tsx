import { useRef } from "react";

export function matchesChapterSearch(label: string, query: string) {
  const normalized = label.normalize("NFKC").toLocaleLowerCase().replace(/\s+/g, "");
  return query.normalize("NFKC").trim().toLocaleLowerCase().split(/\s+/).every(term => normalized.includes(term));
}

export function ChapterListSearch({ label, value, onChange, autoFocus = false, listId, activeId, onKeyDown, placeholder = "搜索" }: {
  label: string; value: string; onChange: (value: string) => void; autoFocus?: boolean;
  listId?: string; activeId?: string; onKeyDown?: React.KeyboardEventHandler<HTMLInputElement>; placeholder?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  return <div className="edit-chapter-search">
    <input ref={input} type="search" aria-label={label} title="按章号或标题搜索" placeholder={placeholder} value={value}
      autoFocus={autoFocus} aria-controls={listId} aria-activedescendant={activeId}
      onChange={event => onChange(event.target.value)} onKeyDown={event => {
        event.stopPropagation();
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Escape" && value) { event.preventDefault(); onChange(""); return; }
        onKeyDown?.(event);
      }} />
    {value && <button type="button" aria-label={`清空${label}`} title="清空搜索" onClick={() => { onChange(""); input.current?.focus(); }}>×</button>}
  </div>;
}
