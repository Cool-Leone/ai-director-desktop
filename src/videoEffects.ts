export type VideoFadeColor = "white" | "black";

export type VideoEffectValues = {
  opacity?: number;
  fadeInColor?: VideoFadeColor | null;
  fadeInDuration?: number;
  fadeOutColor?: VideoFadeColor | null;
  fadeOutDuration?: number;
};

export type VideoEffectChannel = keyof VideoEffectValues;
export type VideoEffectKeyframe = { time: number; effects: VideoEffectValues };
export type VideoEffects = VideoEffectValues & { effectKeyframes?: VideoEffectKeyframe[] };

export const videoEffectChannels: readonly VideoEffectChannel[] = ["opacity", "fadeInColor", "fadeInDuration", "fadeOutColor", "fadeOutDuration"];
export const videoEffectChannelLabels: Record<VideoEffectChannel, string> = { opacity: "不透明度", fadeInColor: "片头淡入颜色", fadeInDuration: "片头淡入时长", fadeOutColor: "片尾淡出颜色", fadeOutDuration: "片尾淡出时长" };

export const visibleVideoEffectKeyframes = (frames: readonly VideoEffectKeyframe[] | undefined, duration: number) =>
  (frames ?? []).filter((frame) => Number.isFinite(frame.time) && frame.time >= 0 && frame.time < duration)
    .sort((left, right) => left.time - right.time);

export const videoEffectKeyframeAtTime = (frames: readonly VideoEffectKeyframe[], time: number) =>
  frames.find((frame) => Math.abs(frame.time - time) < 1e-4);

export const upsertVideoEffectKeyframe = (frames: readonly VideoEffectKeyframe[], time: number, effects: VideoEffectValues): VideoEffectKeyframe[] => {
  const existing = videoEffectKeyframeAtTime(frames, time);
  return existing
    ? frames.map((frame) => frame === existing ? { time, effects: { ...frame.effects, ...effects } } : frame)
    : [...frames, { time, effects }].sort((left, right) => left.time - right.time);
};

export const setVideoFadeShortcut = (effects: VideoEffects | undefined, duration: number, edge: "in" | "out", color: VideoFadeColor | null): VideoEffects => {
  const colorKey = edge === "in" ? "fadeInColor" : "fadeOutColor";
  const durationKey = edge === "in" ? "fadeInDuration" : "fadeOutDuration";
  const otherDurationKey = edge === "in" ? "fadeOutDuration" : "fadeInDuration";
  const frames = visibleVideoEffectKeyframes(effects?.effectKeyframes, duration);
  const sampleTime = edge === "in" ? 0 : Math.max(0, duration - 1e-4);
  const existingDuration = videoEffectValuesAtTime(effects, sampleTime, duration)[durationKey];
  const otherDuration = Math.max(effects?.[otherDurationKey] ?? 0, ...frames.map((frame) => frame.effects[otherDurationKey] ?? 0));
  const available = Math.max(0, duration - otherDuration);
  const fadeDuration = color ? Math.min(existingDuration || 0.5, available) : 0;
  const effectKeyframes = frames.flatMap((frame) => {
    const values = { ...frame.effects };
    delete values[colorKey];
    delete values[durationKey];
    return Object.keys(values).length ? [{ ...frame, effects: values }] : [];
  });
  return { ...effects, [colorKey]: color, [durationKey]: fadeDuration, effectKeyframes };
};

export const videoEffectValuesAtTime = (effects: VideoEffects | undefined, time: number, duration: number): Required<VideoEffectValues> => {
  const base = { opacity: effects?.opacity ?? 100, fadeInColor: effects?.fadeInColor ?? null, fadeInDuration: effects?.fadeInDuration ?? 0, fadeOutColor: effects?.fadeOutColor ?? null, fadeOutDuration: effects?.fadeOutDuration ?? 0 };
  const frames = visibleVideoEffectKeyframes(effects?.effectKeyframes, duration);
  const result = { ...base };
  for (const channel of videoEffectChannels) {
    const points = frames.filter((frame) => frame.effects[channel] !== undefined);
    if (channel === "fadeInColor" || channel === "fadeOutColor") {
      const last = [...points].reverse().find((frame) => frame.time <= time + 1e-4);
      if (last) result[channel] = last.effects[channel] ?? null;
      continue;
    }
    if (!points.length) continue;
    const first = points[0];
    const previous = [...points].reverse().find((frame) => frame.time <= time + 1e-4);
    const next = points.find((frame) => frame.time > time + 1e-4);
    const startTime = previous?.time ?? 0;
    const startValue = previous?.effects[channel] ?? base[channel];
    const endTime = next?.time ?? first.time;
    const endValue = next?.effects[channel] ?? first.effects[channel]!;
    result[channel] = !next || endTime <= startTime ? startValue : startValue + (endValue - startValue) * Math.max(0, Math.min(1, (time - startTime) / (endTime - startTime)));
  }
  result.opacity = Math.max(0, Math.min(100, result.opacity));
  result.fadeInDuration = result.fadeInColor ? Math.max(0, Math.min(duration, result.fadeInDuration)) : 0;
  result.fadeOutDuration = result.fadeOutColor ? Math.max(0, Math.min(duration - result.fadeInDuration, result.fadeOutDuration)) : 0;
  return result;
};

export const videoEffectsAtTime = (effects: VideoEffects | undefined, time: number, duration: number) => {
  const values = videoEffectValuesAtTime(effects, time, duration);
  const opacity = values.opacity / 100;
  const fadeIn = values.fadeInDuration;
  const fadeOut = values.fadeOutDuration;
  if (values.fadeInColor && fadeIn > 0 && time < fadeIn) {
    return { opacity, color: values.fadeInColor, amount: Math.max(0, Math.min(1, 1 - time / fadeIn)) };
  }
  if (values.fadeOutColor && fadeOut > 0 && time >= duration - fadeOut) {
    return { opacity, color: values.fadeOutColor, amount: Math.max(0, Math.min(1, (time - (duration - fadeOut)) / fadeOut)) };
  }
  return { opacity, color: null, amount: 0 };
};
