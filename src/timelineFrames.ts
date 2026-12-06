export const timelineFrame = (seconds: number, frameRate: number) =>
  Number.isFinite(seconds) ? Math.max(0, Math.round(seconds * frameRate)) : 0;

export const timelineTime = (frame: number, frameRate: number) => frame / frameRate;

export const formatTimelineTimecode = (seconds: number, frameRate: number) => {
  const totalFrames = timelineFrame(seconds, frameRate);
  const wholeSeconds = Math.floor(totalFrames / frameRate);
  const hours = Math.floor(wholeSeconds / 3600);
  const minutes = Math.floor(wholeSeconds / 60) % 60;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(wholeSeconds % 60).padStart(2, "0")}:${String(totalFrames % frameRate).padStart(2, "0")}`;
};

export const parseTimelineTimecode = (value: string, frameRate: number) => {
  if (!Number.isFinite(frameRate) || frameRate <= 0) return null;
  const parts = value.trim().split(":");
  if ((parts.length !== 3 && parts.length !== 4) || parts.some((part) => !/^\d+$/.test(part))) return null;
  const [hours, minutes, seconds, frames] = parts.length === 3
    ? [0, Number(parts[0]), Number(parts[1]), Number(parts[2])]
    : parts.map(Number);
  if ([hours, minutes, seconds, frames].some((part) => !Number.isFinite(part)) || minutes > 59 || seconds > 59 || frames >= frameRate) return null;
  return (((hours * 60 + minutes) * 60 + seconds) * frameRate) + frames;
};

export const alignTimelineTime = (seconds: number, frameRate: number) =>
  timelineTime(timelineFrame(seconds, frameRate), frameRate);

export const alignClipDuration = (seconds: number, frameRate: number) =>
  timelineTime(Math.max(1, timelineFrame(seconds, frameRate)), frameRate);

export const matchedVideoFrameCount = (frameCount: number | undefined, sourceDuration: number, sourceFrameRate: number | undefined) =>
  frameCount && Number.isInteger(frameCount) && frameCount > 0 ? frameCount
    : Math.max(1, Math.round(sourceDuration * (sourceFrameRate && sourceFrameRate > 0 ? sourceFrameRate : 25)));

export const matchedVideoDuration = (frameCount: number, timelineFrameRate: number) =>
  timelineTime(Math.max(1, frameCount), timelineFrameRate);

export const matchedVideoSpeed = (sourceDuration: number, frameCount: number, timelineFrameRate: number) =>
  sourceDuration > 0 ? sourceDuration / matchedVideoDuration(frameCount, timelineFrameRate) : 1;

export const videoSpeedMultiplier = (frameCount: number, duration: number, timelineFrameRate: number) =>
  matchedVideoDuration(frameCount, timelineFrameRate) / duration;

export const videoDurationAtSpeed = (frameCount: number, multiplier: number, timelineFrameRate: number) =>
  alignClipDuration(matchedVideoDuration(frameCount, timelineFrameRate) / multiplier, timelineFrameRate);

export const retimeClipTime = (time: number, oldDuration: number, newDuration: number, timelineFrameRate: number) =>
  Math.min(newDuration, alignTimelineTime(time * newDuration / oldDuration, timelineFrameRate));

export const remapTimelineFrameTime = (time: number, oldFrameRate: number, newFrameRate: number) =>
  timelineTime(timelineFrame(time, oldFrameRate), newFrameRate);
