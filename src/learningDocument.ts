import type { LearningVideoFrame } from './LearningVideoEditor';
import { numberedLearningFrames } from './learningFrameOrder.ts';

export type LearningDocument = { path: string; name: string; signature: string };
export function learningDocumentSignature(name: string, frames: LearningVideoFrame[]) {
  return JSON.stringify(["images-only-v3", name, numberedLearningFrames(frames).map(({shot, time, path}) => [shot, time, path])]);
}
