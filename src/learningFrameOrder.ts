import type { LearningVideoFrame } from './LearningVideoEditor';

// Detection IDs remain in saved frames for capture ranges; visible IDs are per video.
export function orderedLearningFrames(frames: LearningVideoFrame[] = []) {
  return [...frames].sort((a, b) => a.time - b.time);
}
export function numberedLearningFrames(frames: LearningVideoFrame[] = []) {
  return orderedLearningFrames(frames).map((frame, index) => ({ ...frame, shot: index + 1 }));
}
