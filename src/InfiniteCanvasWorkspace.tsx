import { useEffect, useRef, useState } from "react";
import { InfiniteCanvas, type CanvasPoint, type ReferenceCanvasHandle } from "./InfiniteCanvas";
import type { ReferenceCanvas2d, ReferenceCanvasGenerationType, StoryboardReferenceMedia } from "./canvasTypes";
import { normalizeGradioVideoSettings } from "./gradioVideoSizes";

type MenuState = { x: number; y: number; point: CanvasPoint };
export function InfiniteCanvasWorkspace<T extends StoryboardReferenceMedia>({ projectId, initial, assets, videoPosters, thumbnail, onPreview, onChange, onImportMedia, generation }: {
  projectId: string; initial?: ReferenceCanvas2d; assets: T[]; videoPosters: Record<string, string>;
  thumbnail: (asset: T) => React.ReactNode; onPreview: (asset: T, onSaved?: (assetId: string) => void) => void; onChange: (canvas: ReferenceCanvas2d) => void;
  onImportMedia: () => Promise<T[] | undefined>;
  generation: Pick<React.ComponentProps<typeof InfiniteCanvas>, "promptLibrary" | "imageProviders" | "activeImageProviderId" | "videoProviders" | "activeVideoProviderId" | "audioProviders" | "activeAudioProviderId" | "imageDefaults" | "imageSettingsError" | "onGenerateImage" | "onGenerateVideo" | "onGenerateAudio" | "onCaptureVideo" | "agentProviders" | "activeAgentProviderId" | "onGenerateText">;
}) {
  const api = useRef<ReferenceCanvasHandle>(null);
  const [assetsOpen, setAssetsOpen] = useState(false);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") { event.preventDefault(); setMenu(null); } };
    window.addEventListener("keydown", onKeyDown);
    menuRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [menu]);
  function showMenu(x: number, y: number) {
    const point = api.current?.toCanvasPoint(x, y);
    if (!point) return;
    setMenu({ x: Math.max(4, Math.min(x, window.innerWidth - 152)), y: Math.max(4, Math.min(y, window.innerHeight - 225)), point });
  }
  function createNode(type: ReferenceCanvasGenerationType | "text") {
    if (menu) api.current?.addNode(type, menu.point);
    setMenu(null);
  }
  async function upload() {
    if (!menu) return;
    const point = menu.point;
    setMenu(null);
    const added = await onImportMedia();
    added?.forEach((asset, index) => api.current?.addAsset(asset.id, { x: point.x + index * 240, y: point.y }, true));
  }
  return <div className="infinite-canvas-surface" aria-label="无限画布">
    <InfiniteCanvas key={projectId} projectId={projectId} active initial={initial} apiRef={api} collapsed={false}
      assets={assets} locked={false} saving={false} thumbnail={thumbnail} videoPosters={videoPosters} onPreview={onPreview} onChange={onChange}
      onEmptyContextMenu={showMenu} onNodeContextMenu={() => setMenu(null)}
      {...generation} gradioVideoDefaults={normalizeGradioVideoSettings()} />
    <button type="button" className="infinite-canvas-assets-toggle" aria-expanded={assetsOpen} onClick={() => setAssetsOpen(open => !open)}>项目素材</button>
    {assetsOpen && <aside className="infinite-canvas-assets" aria-label="当前项目素材"><header><strong>当前项目素材</strong><button type="button" aria-label="关闭项目素材" onClick={() => setAssetsOpen(false)}>×</button></header>{assets.length ? <div className="infinite-canvas-assets-list">{assets.map(asset => <button type="button" key={asset.id} title={`添加 ${asset.name} 到画布`} onClick={() => api.current?.addAsset(asset.id)}><span>{asset.kind === "image" ? thumbnail(asset) : asset.kind === "video" ? "视频" : "音频"}</span><small>{asset.name}</small></button>)}</div> : <p>当前项目暂无素材，请先在素材库中添加。</p>}</aside>}
    {menu && <div className="infinite-canvas-menu-backdrop" onMouseDown={() => setMenu(null)} onContextMenu={event => { event.preventDefault(); setMenu(null); }}><div ref={menuRef} className="infinite-canvas-menu" role="menu" aria-label="画布创建菜单" style={{ left: menu.x, top: menu.y }} onMouseDown={event => event.stopPropagation()}>
      <button type="button" role="menuitem" onClick={() => void upload()}>上传素材</button>
      <button type="button" role="menuitem" onClick={() => createNode("image-generation")}>图片生成</button><button type="button" role="menuitem" onClick={() => createNode("video-generation")}>视频生成</button><button type="button" role="menuitem" onClick={() => createNode("audio-generation")}>音频生成</button><button type="button" role="menuitem" onClick={() => createNode("text")}>文本节点</button>
    </div></div>}
  </div>;
}
