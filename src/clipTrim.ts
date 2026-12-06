export type TrimEdge = "left" | "right";

export type ClipTrimInput = {
  edge: TrimEdge;
  start: number;
  duration: number;
  desiredEdge: number;
  frameRate: number;
  sourceStart?: number;
  sourceDuration?: number;
  sourceStartFrame?: number;
  sourceFrameCount?: number;
  fullSourceFrameCount?: number;
  fullSourceDuration?: number;
};

export type ClipTrimResult = {
  start: number;
  duration: number;
  sourceStart?: number;
  sourceStartFrame?: number;
  sourceFrameCount?: number;
};

export const calculateClipTrim = (input: ClipTrimInput): ClipTrimResult => {
  const { edge, start, duration, frameRate } = input;
  const frame = 1 / frameRate;
  const sourceStartFrame = input.sourceStartFrame;
  const sourceFrameCount = input.sourceFrameCount;
  const hasVideoSource = sourceStartFrame !== undefined && sourceFrameCount !== undefined && input.fullSourceFrameCount !== undefined;
  const speed = input.sourceDuration && input.sourceDuration > 0 ? input.sourceDuration / duration : 1;
  const startFrame = Math.round(start * frameRate);
  const endFrame = Math.round((start + duration) * frameRate);
  let edgeFrame = Math.round(input.desiredEdge * frameRate);

  if (edge === "left") {
    const earliest = hasVideoSource
      ? startFrame - Math.floor(sourceStartFrame! / sourceFrameCount! * duration * frameRate + 1e-6)
      : input.fullSourceDuration !== undefined
        ? startFrame - Math.floor((input.sourceStart ?? 0) / speed * frameRate + 1e-6) : 0;
    edgeFrame = Math.max(0, earliest, Math.min(endFrame - 1, edgeFrame));
  } else {
    const latest = hasVideoSource
      ? startFrame + Math.floor((input.fullSourceFrameCount! - sourceStartFrame!) / sourceFrameCount! * duration * frameRate + 1e-6)
      : input.fullSourceDuration !== undefined
        ? startFrame + Math.floor((input.fullSourceDuration - (input.sourceStart ?? 0)) / speed * frameRate + 1e-6) : Number.MAX_SAFE_INTEGER;
    edgeFrame = Math.max(startFrame + 1, Math.min(latest, edgeFrame));
  }

  const nextStartFrame = edge === "left" ? edgeFrame : startFrame;
  const nextDurationFrames = edge === "left" ? endFrame - edgeFrame : edgeFrame - startFrame;
  const result: ClipTrimResult = { start: nextStartFrame * frame, duration: nextDurationFrames * frame };
  if (hasVideoSource) {
    const sourceDelta = edge === "left" ? Math.max(-sourceStartFrame!, Math.min(sourceFrameCount! - 1, Math.round((edgeFrame - startFrame) / (duration * frameRate) * sourceFrameCount!))) : 0;
    const nextSourceStartFrame = Math.max(0, Math.min(input.fullSourceFrameCount! - 1, sourceStartFrame! + sourceDelta));
    const nextCount = edge === "left"
      ? sourceFrameCount! - sourceDelta
      : Math.round(nextDurationFrames / (duration * frameRate) * sourceFrameCount!);
    result.sourceStartFrame = nextSourceStartFrame;
    result.sourceFrameCount = Math.max(1, Math.min(input.fullSourceFrameCount! - nextSourceStartFrame, nextCount));
  } else if (input.fullSourceDuration !== undefined) {
    result.sourceStart = Math.max(0, (input.sourceStart ?? 0) + (result.start - start) * speed);
  }
  return result;
};
