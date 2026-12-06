import { Fragment, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { StoryboardShot } from "./storyboardShots";
import { storyboardPromptVariantLabels, storyboardVariantPrompt, type StoryboardPromptVariant } from "./storyboardPromptVariants";

type MenuPosition = { x: number; y: number; trigger: HTMLElement };

function keyboardMenuPosition(event: KeyboardEvent<HTMLElement>): MenuPosition | undefined {
  if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
  event.preventDefault();
  const rect = event.currentTarget.getBoundingClientRect();
  return { x: rect.left, y: rect.bottom, trigger: event.currentTarget };
}

function pointerMenuPosition(event: MouseEvent<HTMLElement>): MenuPosition {
  event.preventDefault();
  event.currentTarget.focus({ preventScroll: true });
  return { x: event.clientX, y: event.clientY, trigger: event.currentTarget };
}

// Only 新分镜 can be restored; it falls back to the live 原分镜 text.
function resetLabel(scope: "chapter" | "shot"): string {
  return `恢复${scope === "chapter" ? "本章" : "本镜"}新分镜为原分镜`;
}

function PromptResetMenu({ position, label, disabled, onReset, onClose }: {
  position: MenuPosition; label: string; disabled: boolean; onReset: () => void; onClose: () => void;
}) {
  const menuRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useLayoutEffect(() => {
    const menu = menuRef.current!;
    const bounds = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(position.x, window.innerWidth - bounds.width - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(position.y, window.innerHeight - bounds.height - 8))}px`;
    (menu.querySelector<HTMLButtonElement>("button:not(:disabled)") ?? menu).focus();
    const close = () => closeRef.current();
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("blur", close);
      if (position.trigger.isConnected) position.trigger.focus({ preventScroll: true });
    };
  }, [position]);
  return createPortal(<div className="storyboard-prompt-context-backdrop" onMouseDown={event => { event.stopPropagation(); if (event.target === event.currentTarget) onClose(); }} onContextMenu={event => { event.preventDefault(); event.stopPropagation(); onClose(); }}>
    <div ref={menuRef} className="reference-context-menu storyboard-prompt-context-menu" role="menu" aria-label="提示词恢复菜单" tabIndex={-1}
      style={{ left: position.x, top: position.y }} onContextMenu={event => { event.preventDefault(); event.stopPropagation(); }} onKeyDown={event => {
        if (event.key === "Escape" || event.key === "Tab") { event.preventDefault(); event.stopPropagation(); onClose(); }
        if (["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) { event.preventDefault(); menuRef.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus(); }
      }}>
      <button type="button" role="menuitem" disabled={disabled} onClick={() => { onClose(); onReset(); }}>{label}</button>
    </div>
  </div>, document.body);
}

export function StoryboardPromptTabs({ variant, disabled, onSelect, onReset, canReset, resetScope = "chapter" }: {
  variant: StoryboardPromptVariant; disabled: boolean; onSelect: (variant: StoryboardPromptVariant) => void;
  onReset: (variant: StoryboardPromptVariant) => void; canReset: (variant: StoryboardPromptVariant) => boolean; resetScope?: "chapter" | "shot";
}) {
  const [menu, setMenu] = useState<MenuPosition | null>(null);
  useEffect(() => { setMenu(null); }, [variant, disabled]);
  return <><div className="storyboard-prompt-variant-tabs" role="group" aria-label="分镜提示词版本">
    {(["original", "modified"] as const).map(item => <Fragment key={item}>
      <button type="button" aria-pressed={variant === item} className={variant === item ? "active" : ""} disabled={disabled} aria-haspopup={item === "modified" ? "menu" : undefined}
        title={item === "original" ? "原分镜（只读，由提取分镜生成）" : `右键${resetScope === "chapter" ? "恢复本章" : "恢复本镜"}新分镜为原分镜`}
        onContextMenu={item === "original" || disabled ? undefined : event => setMenu(pointerMenuPosition(event))}
        onKeyDown={item === "original" || disabled ? undefined : event => { const position = keyboardMenuPosition(event); if (position) setMenu(position); }}
        onClick={() => { setMenu(null); onSelect(item); }}>{storyboardPromptVariantLabels[item]}</button>
    </Fragment>)}
  </div>{menu && !disabled && <PromptResetMenu position={menu} label={resetLabel(resetScope)} disabled={!canReset("modified")} onReset={() => onReset("modified")} onClose={() => setMenu(null)} />}</>;
}

export function StoryboardPromptEditor({ shot, variant, label, id, disabled, onChange, onReset, onFlush, onSelect, action }: {
  shot: StoryboardShot; variant: StoryboardPromptVariant; label: string; id?: string; disabled: boolean;
  onChange: (prompt: string) => void; onReset: (variant: StoryboardPromptVariant) => void; onFlush: () => void;
  onSelect?: (variant: StoryboardPromptVariant) => void;
  action?: ReactNode;
}) {
  const original = variant === "original";
  const [menu, setMenu] = useState<MenuPosition | null>(null);
  useEffect(() => { setMenu(null); }, [shot.id, variant, disabled]);
  const canReset = (item: StoryboardPromptVariant) => item === "modified" && shot.promptVariants?.modified !== undefined;
  return <div className="storyboard-prompt-editor">
    {onSelect && (action ? <div className="storyboard-prompt-variant-row"><StoryboardPromptTabs variant={variant} disabled={disabled} onSelect={onSelect} onReset={onReset} canReset={canReset} resetScope="shot" />{action}</div> : <StoryboardPromptTabs variant={variant} disabled={disabled} onSelect={onSelect} onReset={onReset} canReset={canReset} resetScope="shot" />)}
    <textarea id={id} aria-label={label} title={original ? "原分镜（只读）" : "右键恢复本镜新分镜为原分镜"} readOnly={original} disabled={disabled} value={storyboardVariantPrompt(shot, variant)} placeholder={original ? "本镜暂无原分镜提示词" : "填写新分镜提示词…"} onChange={event => { if (!original) onChange(event.target.value); }} onBlur={onFlush} spellCheck={false}
      onContextMenu={original || disabled ? undefined : event => setMenu(pointerMenuPosition(event))}
      onKeyDown={original || disabled ? undefined : event => { const position = keyboardMenuPosition(event); if (position) setMenu(position); }} />
    {menu && !original && !disabled && <PromptResetMenu position={menu} label={resetLabel("shot")} disabled={!canReset("modified")} onReset={() => onReset("modified")} onClose={() => setMenu(null)} />}
  </div>;
}
