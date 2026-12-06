import { useEffect, useRef, useState } from "react";
import { StoryboardClipPlayer } from "./StoryboardSourceClip";
import { learningClipThumbnail } from "./learningClipThumbnails";

type Video = { id: string; name: string; url: string; localPath?: string };

function VideoVersionThumbnail({ video, version, latest, selected, poster, onSelect }: {
  video: Video; version: number; latest: boolean; selected: boolean; poster?: string; onSelect: () => void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const [thumbnail, setThumbnail] = useState(poster);
  useEffect(() => {
    let disposed = false;
    if (poster) { setThumbnail(poster); return; }
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      void learningClipThumbnail(video.localPath || video.url, 0).then(url => { if (!disposed) setThumbnail(url); }).catch(() => undefined);
    }, { rootMargin: "80px" });
    if (button.current) observer.observe(button.current);
    return () => { disposed = true; observer.disconnect(); };
  }, [video.localPath, video.url, poster]);
  useEffect(() => {
    const node = button.current, strip = node?.parentElement;
    if (!selected || !node || !strip) return;
    const left = node.getBoundingClientRect().left - strip.getBoundingClientRect().left + strip.scrollLeft;
    if (left < strip.scrollLeft) strip.scrollLeft = left;
    else if (left + node.offsetWidth > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = left + node.offsetWidth - strip.clientWidth;
  }, [selected]);
  return <button ref={button} type="button" className="storyboard-video-version" aria-label={`播放版本 V${version}${latest ? "（最新）" : ""}`} aria-pressed={selected} title={`${video.name} · V${version}${latest ? " · 最新" : ""}`} onClick={onSelect}>
    <span className="storyboard-video-version-image">{thumbnail ? <img src={thumbnail} alt="" /> : <span aria-hidden="true">▶</span>}</span>
    {latest && <span className="storyboard-video-version-latest" aria-hidden="true" />}
  </button>;
}

export function StoryboardVideoPreview({ videos, number, activeId, onActivate, onStop, onRemove, removingDisabled, posters, onSelectedVersion, onImport }: {
  videos: Video[]; number: string; activeId: string; onActivate: (id: string) => void; onStop: () => void;
  onRemove: (id: string) => void; removingDisabled: boolean; posters: Record<string, string>; onSelectedVersion?: (id: string | undefined) => void; onImport: (file?: File) => Promise<void>;
}) {
  const [selectedId, setSelectedId] = useState(videos[0]?.id);
  const [latestId, setLatestId] = useState(videos[0]?.id);
  const [muted, setMuted] = useState(false);
  const [importing, setImporting] = useState(false);
  const [dragging, setDragging] = useState(false);
  const importVideo = async (file?: File) => { if (importing || removingDisabled) return; setImporting(true); try { await onImport(file); } finally { setImporting(false); } };
  const [playbackVersion, setPlaybackVersion] = useState(0);
  const latestChanged = latestId !== videos[0]?.id;
  useEffect(() => {
    if (!latestChanged) return;
    setLatestId(videos[0]?.id); setSelectedId(videos[0]?.id); onStop();
  }, [videos[0]?.id]);
  const selected = latestChanged ? videos[0] : videos.find(video => video.id === selectedId) ?? videos[0];
  useEffect(() => { onSelectedVersion?.(selected?.id); }, [selected?.id]);
  if (!selected) return <div className={`storyboard-clip-player storyboard-generated-empty${dragging ? " is-dragging" : ""}`} onDragOver={event => { if (event.dataTransfer.types.includes("Files")) { event.preventDefault(); setDragging(true); } }} onDragLeave={() => setDragging(false)} onDrop={event => { event.preventDefault(); setDragging(false); const files = Array.from(event.dataTransfer.files); if (files.length !== 1) { window.alert("请选择一个视频文件。"); return; } void importVideo(files[0]); }}><button type="button" className="storyboard-source-screen storyboard-video-import" aria-label={`导入分镜 ${number} 视频`} disabled={importing || removingDisabled} onClick={() => void importVideo()}><strong>{importing ? "正在导入…" : "＋ 点击导入视频"}</strong><span>支持 MP4、MOV、WEBM、M4V，或拖拽至此</span></button></div>;
  const index = videos.indexOf(selected);
  return <StoryboardClipPlayer key={selected.id} path={selected.localPath || selected.url} label={`分镜 ${number} 生成视频`} generated
    active={!latestChanged && activeId === selected.id} onActivate={() => onActivate(selected.id)} poster={selected.localPath ? posters[selected.localPath] : undefined}
    muted={muted} onMutedChange={setMuted} playbackVersion={playbackVersion}
    details={<div className="storyboard-video-versions" role="group" aria-label={`分镜 ${number} 视频版本`}>
      {videos.map((video, i) => <VideoVersionThumbnail key={video.id} video={video} version={videos.length - i} latest={i === 0} selected={video.id === selected.id} poster={video.localPath ? posters[video.localPath] : undefined}
        onSelect={() => { setSelectedId(video.id); setPlaybackVersion(value => value + 1); onActivate(video.id); }} />)}
    </div>}
    overlay={<span className="storyboard-media-latest">{index === 0 ? "最新" : `版本 ${videos.length - index}`}</span>}
    actions={<><button type="button" aria-label={`替换分镜 ${number} 视频`} title="导入新视频作为最新版本，保留历史版本" disabled={removingDisabled || importing} onClick={() => void importVideo()}>{importing ? "导入中…" : "替换"}</button><button type="button" aria-label={`从本镜移除视频 ${selected.name}`} title="从本镜移除，素材库中保留" disabled={removingDisabled} onClick={() => { onStop(); onRemove(selected.id); }}>删除</button></>} />;
}
