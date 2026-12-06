import type { LearningReferenceVideo } from "./LearningVideoEditor";
import { learningGenerationRows } from "./learningShotGrouping.ts";
import type { StoryboardShot } from "./storyboardShots";

export function storyboardSourceClip(reference: LearningReferenceVideo | undefined, shot: StoryboardShot) {
  if (!reference) return undefined;
  const id = shot.parentShotId ?? shot.id;
  const rows = learningGenerationRows(reference);
  const row = rows.find(row => id === `learning-shot:${row.key}`);
  if (row) return { start: row.start, end: row.end };
  // A stale stable ID must not silently point at a different shot after regrouping.
  if (id.startsWith("learning-shot:") || shot.parentShotId) return undefined;
  // Older extracted tables stored source bounds only in the original prompt.
  const match = shot.prompt.match(/(?:原片\s*|镜头\s*\d+\s*[｜|]\s*)(\d+(?:\.\d+)?)\s*[–—~-]\s*(\d+(?:\.\d+)?)\s*s/i);
  if (!match) return undefined;
  const start = Number(match[1]), end = Number(match[2]);
  if (end <= start || (reference.duration !== undefined && end > reference.duration + 0.001)) return undefined;
  return { start, end };
}
