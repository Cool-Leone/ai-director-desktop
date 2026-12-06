export type PreviewWarmupClip = { id: string; start: number; duration: number };

export const previewHandoffTime = (currentEnd: number, nextStart: number, time: number, frameRate: number) =>
  Math.abs(nextStart - currentEnd) <= 1e-3 && time - nextStart <= 1 / frameRate ? nextStart : time;

export const upcomingPreviewClipIds = (clips: readonly PreviewWarmupClip[], activeId: string | null, time: number, limit = 2, leadSeconds = 5) => {
  const active = clips.find((clip) => clip.id === activeId);
  const after = active ? active.start + 1e-4 : time - 1e-4;
  return clips.filter((clip) => clip.id !== activeId && clip.start >= after && clip.start <= time + leadSeconds)
    .sort((left, right) => left.start - right.start)
    .slice(0, limit).map((clip) => clip.id);
};

export const warmAudioClipIds = (clips: readonly PreviewWarmupClip[], time: number, leadSeconds = 5, upcomingLimit = 2) => {
  const active = clips.filter((clip) => time >= clip.start && time < clip.start + clip.duration);
  const upcoming = clips.filter((clip) => clip.start > time && clip.start <= time + leadSeconds)
    .sort((left, right) => left.start - right.start).slice(0, upcomingLimit);
  return new Set([...active, ...upcoming].map((clip) => clip.id));
};
