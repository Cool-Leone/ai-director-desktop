import type { LearningReferenceVideo, LearningVideoClip } from "./LearningVideoEditor";

export type LearningShotRow = { key: string; number: string; start: number; end: number; frameRate?: number; clip?: LearningVideoClip; sources?: LearningShotRow[]; reason?: string };
export function learningShotRows(video?: LearningReferenceVideo): LearningShotRow[] {
  if (!video) return [];
  const ranges = video.draftShots ?? video.clips?.map(clip => ({ index: clip.shot, start: clip.start, end: clip.end })) ?? [];
  return [...ranges].sort((a, b) => a.start - b.start).map((range, index) => ({
    key: `${range.index}:${range.start}:${range.end}`,
    number: String(index + 1).padStart(2, "0"), start: range.start, end: range.end, frameRate: video.frameRate,
    clip: video.clips?.find(clip => clip.start === range.start && clip.end === range.end),
  }));
}
export const learningShotTime = (seconds: number) => `${Math.floor(seconds / 60)}:${(seconds % 60).toFixed(3).padStart(6, "0")}`;
export function learningShotText(rows: LearningShotRow[], prompts: Record<string, string>) {
  return rows.filter(row => prompts[row.key]?.trim()).map(row => {
    const text = prompts[row.key].trim();
    return row.sources && text.startsWith(`镜头 ${row.number}｜`) ? text : `镜头 ${row.number}｜${row.start.toFixed(3)}–${row.end.toFixed(3)}s\n${text}`;
  }).join("\n\n");
}
