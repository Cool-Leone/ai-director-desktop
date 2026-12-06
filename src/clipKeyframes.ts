import { normalizeClipTransform, type CanvasPixelSize, type ClipTransform, type EditClipTransform } from "./clipTransform.ts";

export type TransformChannel = "scaleX" | "scaleY" | "x" | "y" | "rotation";
export type ClipKeyframe = { time: number; transform: Partial<EditClipTransform> };

export const transformChannels: readonly TransformChannel[] = ["scaleX", "scaleY", "x", "y", "rotation"];
export const transformChannelLabels: Record<TransformChannel, string> = { scaleX: "缩放宽度", scaleY: "缩放高度", x: "位置 X", y: "位置 Y", rotation: "旋转" };

export const visibleClipKeyframes = <T extends { time: number }>(keyframes: readonly T[] | undefined, duration: number): T[] =>
  (keyframes ?? []).filter((keyframe) => Number.isFinite(keyframe.time) && keyframe.time >= 0 && keyframe.time < duration);

export const pasteClipKeyframes = <T extends { time: number }>(keyframes: readonly T[] | undefined, duration: number, alignTime: (time: number) => number): T[] =>
  visibleClipKeyframes(keyframes, duration).map((keyframe) => ({ ...keyframe, time: alignTime(keyframe.time) }));

export const keyframeChannels = (keyframe: ClipKeyframe): TransformChannel[] => transformChannels.filter((channel) =>
  keyframe.transform[channel] !== undefined || channel.startsWith("scale") && keyframe.transform.scale !== undefined);

export const keyframeAtTime = (keyframes: readonly ClipKeyframe[], time: number) => keyframes.find((keyframe) => Math.abs(keyframe.time - time) < 1e-4);

export const clipKeyframePatch = (transform: ClipTransform, channels: readonly TransformChannel[]): Partial<EditClipTransform> => {
  const selected = new Set(channels);
  if (transform.linked && (selected.has("scaleX") || selected.has("scaleY"))) {
    selected.add("scaleX");
    selected.add("scaleY");
  }
  const patch: Partial<EditClipTransform> = {};
  for (const channel of selected) patch[channel] = transform[channel];
  if (selected.has("x") || selected.has("y")) patch.positionUnit = "px";
  return patch;
};

export const upsertClipKeyframe = (keyframes: readonly ClipKeyframe[], time: number, transform: Partial<EditClipTransform>): ClipKeyframe[] => {
  const existing = keyframeAtTime(keyframes, time);
  const nextTransform = existing ? { ...existing.transform, ...transform } : transform;
  if (existing?.transform.scale !== undefined && (transform.scaleX !== undefined || transform.scaleY !== undefined)) {
    nextTransform.scaleX ??= existing.transform.scale;
    nextTransform.scaleY ??= existing.transform.scale;
    delete nextTransform.scale;
  }
  return existing
    ? keyframes.map((keyframe) => keyframe === existing ? { time, transform: nextTransform } : keyframe)
    : [...keyframes, { time, transform: nextTransform }].sort((left, right) => left.time - right.time);
};

export const interpolateClipTransform = (baseTransform: EditClipTransform | undefined, keyframes: readonly ClipKeyframe[] | undefined, localTime: number, duration: number, canvas: CanvasPixelSize): ClipTransform => {
  const base = normalizeClipTransform(baseTransform ?? (keyframes?.length ? { fit: "contain", x: 0, y: 0 } : undefined), canvas);
  const frames = visibleClipKeyframes(keyframes, duration).sort((left, right) => left.time - right.time);
  const result = { ...base };
  for (const channel of transformChannels) {
    const channelFrames = frames.filter((frame) => keyframeChannels(frame).includes(channel));
    if (!channelFrames.length) continue;
    const points = channelFrames.map((frame) => ({ time: frame.time, value: normalizeClipTransform(frame.transform, canvas)[channel] }));
    if (points[0].time > 1e-4) points.unshift({ time: 0, value: base[channel] });
    const nextIndex = points.findIndex((point) => point.time >= localTime - 1e-4);
    if (nextIndex <= 0) result[channel] = (points[nextIndex] ?? points[points.length - 1]).value;
    else {
      const previous = points[nextIndex - 1];
      const next = points[nextIndex];
      result[channel] = previous.value + (next.value - previous.value) * (localTime - previous.time) / (next.time - previous.time);
    }
  }
  return normalizeClipTransform(result, canvas);
};
