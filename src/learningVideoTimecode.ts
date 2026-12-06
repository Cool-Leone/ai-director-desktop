// WebView currentTime is rounded to microseconds. Treat only that rounding noise
// as a frame boundary; other positions belong to the frame already on screen.
export const learningFrameTolerance = 0.000004;
export function learningFrameRate(frameRate = 24): number {
  return Number.isFinite(frameRate) && frameRate > 0 ? frameRate : 24;
}

export function learningVideoFrame(seconds: number, frameRate = 24): number {
  const rate = learningFrameRate(frameRate);
  return Number.isFinite(seconds) ? Math.floor((Math.max(0, seconds) + learningFrameTolerance) * rate) : 0;
}

export function learningVideoFrameTime(seconds: number, frameRate = 24): number {
  const time = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  const rate = learningFrameRate(frameRate);
  const boundary = Math.round(time * rate) / rate;
  return Math.abs(time - boundary) <= learningFrameTolerance ? boundary : time;
}

export function learningVideoSeekTime(seconds: number, frameRate = 24): number {
  const time = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  const rate = learningFrameRate(frameRate);
  const boundary = Math.round(time * rate) / rate;
  // Seek just inside the intended frame, so subtracting a clip's source offset
  // cannot round down to the preceding frame during WebView's unit conversion.
  return boundary > 0 && Math.abs(time - boundary) <= learningFrameTolerance ? boundary + 0.000002 : time;
}

export function learningVideoTimecode(seconds: number, frameRate = 24): string {
  const rate = learningFrameRate(frameRate);
  return learningVideoFrameLabel(learningVideoFrame(seconds, rate), rate);
}

function learningVideoFrameLabel(totalFrames: number, rate: number): string {
  const fps = Math.max(1, Math.round(rate));
  const frames = totalFrames % fps;
  const totalSeconds = Math.floor(totalFrames / fps);
  return [Math.floor(totalSeconds / 60), totalSeconds % 60, frames].map(value => String(value).padStart(2, "0")).join(":");
}

export function learningVideoDurationTimecode(start: number, end: number, frameRate = 24): string {
  const rate = learningFrameRate(frameRate);
  return learningVideoFrameLabel(Math.max(0, learningVideoFrame(end, rate) - learningVideoFrame(start, rate)), rate);
}
