import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";

export function StoryboardPromptGenerationDialog({ overwrite, onClose, onGenerate }: {
  overwrite: boolean;
  onClose: () => void; onGenerate: () => void;
}) {
  const dialog = useRef<HTMLFormElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    dialog.current?.querySelector<HTMLButtonElement>('button[aria-label]')?.focus();
    return () => { if (previous?.isConnected) previous.focus({ preventScroll: true }); };
  }, []);
  return createPortal(<div className="asset-modal-backdrop app-dialog-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <form ref={dialog} className="app-dialog storyboard-prompt-generation-dialog" role="dialog" aria-modal="true" aria-labelledby="storyboard-generation-title" aria-describedby="storyboard-generation-description" onSubmit={event => { event.preventDefault(); onGenerate(); }} onKeyDown={event => {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); }
      if (event.key === "Tab") {
        const elements = [...dialog.current!.querySelectorAll<HTMLElement>('button:not(:disabled)')];
        const first = elements[0], last = elements[elements.length - 1];
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    }}>
      <header className="app-dialog-heading"><div><span className="panel-kicker">分镜 · 新分镜</span><h2 id="storyboard-generation-title">生成新分镜</h2></div><button type="button" className="icon-button" aria-label="关闭生成新分镜" onClick={onClose}>×</button></header>
      <p className="app-dialog-description" id="storyboard-generation-description">逐镜把本章原分镜改写为新分镜，每镜一次请求，参考前后各两镜；原分镜保持不变。</p>
      {overwrite && <p className="app-dialog-message app-dialog-warning">本章已有新分镜，开始生成后将覆盖对应镜次的内容。</p>}
      <div className="storyboard-generation-options">
        <p>每个镜次一次 AI 调用，耗时随镜数增加。生成后可逐镜手动修改，右键可恢复为原分镜。</p>
      </div>
      <footer className="app-dialog-actions"><button type="button" className="cancel-button" onClick={onClose}>取消</button><button type="submit" className="primary-button">开始生成</button></footer>
    </form>
  </div>, document.body);
}
