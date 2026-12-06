import { useCallback, useRef } from "react";

export function visualToolbarMinimum(editor: HTMLElement, kind: "script" | "storyboard") {
  return Number.parseFloat(editor.style.getPropertyValue(`--${kind}-toolbar-min-width`)) || 220;
}

// Measure the complete toolbar, including live word counts and speech controls.
// The grid gives these widths priority over the user's preferred chapter width.
export function useVisualToolbarWidths() {
  const cleanup = useRef<() => void>();
  return useCallback((editor: HTMLElement | null) => {
    cleanup.current?.();
    cleanup.current = undefined;
    if (!editor) return;
    let disposed = false;
    const measure = () => {
      if (disposed) return;
      const widths = { script: 0, storyboard: 0 };
      for (const [kind, selector] of [["script", ".visual-script-panel"], ["storyboard", ".visual-prompt-panel"]] as const) {
        const panel = editor.querySelector<HTMLElement>(selector);
        const heading = panel?.querySelector<HTMLElement>(".chapter-body-heading");
        if (!panel || panel.hidden || !heading) continue;
        observer.observe(heading);
        const style = getComputedStyle(panel);
        const children = [...heading.children] as HTMLElement[];
        children.forEach(child => observer.observe(child));
        widths[kind] = Math.ceil(children.reduce((sum, child) => sum + child.offsetWidth, 0)
          + Number.parseFloat(getComputedStyle(heading).columnGap)
          + Number.parseFloat(style.paddingLeft) + Number.parseFloat(style.paddingRight) + 2);
        const property = `--${kind}-toolbar-min-width`;
        const value = `${widths[kind]}px`;
        if (editor.style.getPropertyValue(property) !== value) editor.style.setProperty(property, value);
      }
      const scriptDivider = editor.querySelector<HTMLElement>(".visual-script-resizer");
      const editing = editor.querySelector<HTMLElement>(".visual-editing-panels");
      const chapter = editor.querySelector<HTMLElement>(".chapter-outline-panel");
      const chapterMinimum = chapter && !chapter.hidden ? 64 : 0;
      const dividers = (chapterMinimum ? 6 : 0) + 6;
      const stacked = Boolean(widths.script && widths.storyboard && editing
        && editing.clientWidth < widths.script + widths.storyboard + chapterMinimum + dividers);
      editor.dataset.editorsStacked = String(stacked);
      if (stacked && editing) {
        const maximum = Math.max(chapterMinimum, editing.clientWidth - Math.max(widths.script, widths.storyboard) - (chapterMinimum ? 6 : 0));
        editor.style.setProperty("--stacked-outline-maximum", `${maximum}px`);
      }
      scriptDivider?.setAttribute("aria-valuemin", String(widths.script));
      scriptDivider?.setAttribute("aria-valuenow", String(editor.querySelector<HTMLElement>(".visual-script-panel")?.offsetWidth ?? 0));

      const search = editor.querySelector<HTMLElement>("#visual-chapter-panel .chapter-search");
      const chapterList = editor.querySelector<HTMLElement>("#visual-chapter-panel .chapter-outline-list");
      const firstChapter = chapterList?.querySelector<HTMLElement>(".visual-prompt-node");
      const scriptPanel = editor.querySelector<HTMLElement>(".visual-script-panel");
      const storyboardPanel = editor.querySelector<HTMLElement>(".visual-prompt-panel");
      const referencePanel = scriptPanel && !scriptPanel.hidden ? scriptPanel : storyboardPanel && !storyboardPanel.hidden ? storyboardPanel : null;
      const toolbarControl = referencePanel?.querySelector<HTMLElement>(referencePanel === scriptPanel ? ".chapter-speech-button" : ".framework-generate-button");
      const textarea = referencePanel?.querySelector<HTMLElement>("textarea");
      const scale = editor.offsetWidth ? editor.getBoundingClientRect().width / editor.offsetWidth : 1;
      if (chapter && !chapter.hidden && search && toolbarControl && chapterList && firstChapter && textarea && scale > 0) {
        const searchOffset = Number.parseFloat(editor.style.getPropertyValue("--visual-chapter-search-offset")) || 0;
        const nextSearchOffset = searchOffset + (toolbarControl.getBoundingClientRect().top - search.getBoundingClientRect().top) / scale;
        if (Math.abs(nextSearchOffset - searchOffset) > 0.25) {
          editor.style.setProperty("--visual-chapter-search-offset", `${nextSearchOffset}px`);
        }

        const currentListPadding = Number.parseFloat(editor.style.getPropertyValue("--visual-chapter-list-padding"));
        const listPadding = Number.isFinite(currentListPadding) ? currentListPadding : 4;
        const nextListPadding = Math.max(0, listPadding + (textarea.getBoundingClientRect().top - firstChapter.getBoundingClientRect().top) / scale - chapterList.scrollTop);
        if (Math.abs(nextListPadding - listPadding) > 0.25) {
          editor.style.setProperty("--visual-chapter-list-padding", `${nextListPadding}px`);
        }
      } else if (!referencePanel) {
        editor.style.removeProperty("--visual-chapter-search-offset");
        editor.style.removeProperty("--visual-chapter-list-padding");
      }
    };
    const observer = new ResizeObserver(measure);
    const mutations = new MutationObserver(measure);
    observer.observe(editor);
    mutations.observe(editor, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["hidden", "class"] });
    measure();
    void document.fonts.ready.then(measure);
    cleanup.current = () => {
      disposed = true;
      observer.disconnect();
      mutations.disconnect();
    };
  }, []);
}
