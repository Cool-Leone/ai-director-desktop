import React, { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

// Keep one mounted panel while moving it between the workspace and editor.
export function SharedPanelDock({ destination, children }: { destination: HTMLElement | null; children: React.ReactNode }) {
  const home = useRef<HTMLDivElement>(null);
  const [mount] = useState(() => { const node = document.createElement("div"); node.className = "shared-ai-panel-mount"; return node; });
  useLayoutEffect(() => {
    (destination ?? home.current)?.appendChild(mount);
    return () => { mount.remove(); };
  }, [destination, mount]);
  return <><div ref={home} className="shared-ai-panel-home" hidden={Boolean(destination)} />{createPortal(children, mount)}</>;
}
