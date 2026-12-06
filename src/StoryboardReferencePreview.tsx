import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

type Reference = { id: string; name: string };

export function StoryboardReferencePreview<T extends Reference>({ references, number, materialCount, thumbnail, mediaLabel, onRemove, removingDisabled }: {
  references: T[]; number: string; materialCount: number;
  thumbnail: (asset: T) => ReactNode; mediaLabel: (asset: T) => string;
  onRemove: (asset: T) => void; removingDisabled: boolean;
}) {
  const [selectedId, setSelectedId] = useState(references[0]?.id);
  const strip = useRef<HTMLDivElement>(null);
  const selected = references.find(asset => asset.id === selectedId) ?? references[0];
  const index = selected ? references.indexOf(selected) : -1;
  useLayoutEffect(() => {
    const list = strip.current;
    const button = list?.querySelector<HTMLButtonElement>('[aria-pressed="true"]');
    if (!list || !button) return;
    const left = button.getBoundingClientRect().left - list.getBoundingClientRect().left + list.scrollLeft;
    if (left < list.scrollLeft) list.scrollLeft = left;
    else if (left + button.offsetWidth > list.scrollLeft + list.clientWidth) list.scrollLeft = left + button.offsetWidth - list.clientWidth;
  }, [selected?.id, index]);

  return <div className="storyboard-clip-player storyboard-reference-preview-player" role="region" aria-label={`分镜 ${number} 预演参考`}>
    <div className="storyboard-source-screen">
      <div className="storyboard-reference-main" title={selected ? selected.name : undefined}>
        {selected ? thumbnail(selected) : <span>未选参考图</span>}
      </div>
      {selected && <>
        <span className="storyboard-media-latest">{mediaLabel(selected)}</span>
        <span className="storyboard-selected-reference-number">图{materialCount + index + 1} · 站位姿态参考</span>
        <div className="storyboard-media-item-actions"><button type="button" aria-label={`取消参考 ${selected.name}`} title="取消使用，生成结果中保留" disabled={removingDisabled} onClick={() => onRemove(selected)}>×</button></div>
      </>}
    </div>
    <div className="storyboard-source-range">
      <div ref={strip} className="storyboard-video-versions storyboard-reference-thumbnails" role="group" aria-label={`分镜 ${number} 已选预演参考图`}>
        {references.map((asset, i) => <button key={asset.id} type="button" className="storyboard-video-version" data-reference-id={asset.id} aria-label={`预览分镜 ${number} 参考图 ${i + 1}`} aria-pressed={selected?.id === asset.id} title={`图${materialCount + i + 1} · ${asset.name}`} onClick={() => setSelectedId(asset.id)}>
          <span className="storyboard-video-version-image">{thumbnail(asset)}</span>
        </button>)}
        {!references.length && <span className="storyboard-pose-help">选择参考图后将在这里显示</span>}
      </div>
    </div>
  </div>;
}
