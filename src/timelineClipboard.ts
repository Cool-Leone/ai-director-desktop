export const nextAvailableClipStart = (
  desired: number,
  duration: number,
  occupied: Array<{ start: number; duration: number }>,
) => {
  let start = Math.max(0, desired);
  for (const clip of [...occupied].sort((a, b) => a.start - b.start)) {
    if (start + duration <= clip.start) break;
    if (start < clip.start + clip.duration) start = clip.start + clip.duration;
  }
  return start;
};
