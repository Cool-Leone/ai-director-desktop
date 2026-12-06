import type { LearningVideoFrame } from "./LearningVideoEditor";

export const LEARNING_SHOT_BATCH_SIZE = 9;

export function learningSceneBatches(frames: LearningVideoFrame[], starts: number[] = []) {
  const boundaries = [...new Set(starts.filter(Number.isFinite))].sort((a, b) => a - b);
  const batches: { scene: number; frames: LearningVideoFrame[] }[] = [];
  for (const frame of [...frames].sort((a, b) => a.time - b.time)) {
    const scene = 1 + boundaries.filter(start => start <= frame.time).length;
    const last = batches[batches.length - 1];
    if (!last || last.scene !== scene || last.frames.length === LEARNING_SHOT_BATCH_SIZE) batches.push({ scene, frames: [frame] });
    else last.frames.push(frame);
  }
  return batches;
}

// Spatial colour histograms provide a local estimate, not a semantic scene label.
export function estimateSceneStarts(frames: LearningVideoFrame[], signatures: number[][]) {
  const starts: number[] = [];
  for (let i = 1; i < frames.length; i++) {
    if (frames[i].shot === frames[i - 1].shot) continue;
    const previous = signatures[i - 1], current = signatures[i];
    const distance = current.reduce((sum, value, j) => sum + Math.abs(value - previous[j]), 0) / 2;
    if (distance > 0.55) starts.push(frames[i].start);
  }
  return [...new Set(starts)];
}
