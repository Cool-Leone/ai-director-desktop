export type AudioChannel = "volumeDb" | "fadeIn" | "fadeOut";
export type AudioKeyframe = { time: number; volumeDb?: number; fadeIn?: number; fadeOut?: number };
export type AudioParameters = { volumeDb: number; fadeIn: number; fadeOut: number };

export const audioChannels: readonly AudioChannel[] = ["volumeDb", "fadeIn", "fadeOut"];
export const audioChannelLabels: Record<AudioChannel, string> = { volumeDb: "音量", fadeIn: "淡入时长", fadeOut: "淡出时长" };
export const defaultAudioParameters: AudioParameters = { volumeDb: 0, fadeIn: 0, fadeOut: 0 };

export const visibleAudioKeyframes = (frames: readonly AudioKeyframe[] | undefined, duration: number) =>
  (frames ?? []).filter((frame) => Number.isFinite(frame.time) && frame.time >= 0 && frame.time < duration)
    .map((frame) => ({ ...frame, ...Object.fromEntries(audioChannels.filter((channel) => Number.isFinite(frame[channel])).map((channel) => [channel, clampAudioValue(channel, frame[channel]!, duration)])) }))
    .sort((left, right) => left.time - right.time);

export const audioKeyframeAtTime = (frames: readonly AudioKeyframe[], time: number) => frames.find((frame) => Math.abs(frame.time - time) < 1e-4);

export const upsertAudioKeyframe = (frames: readonly AudioKeyframe[], time: number, patch: Partial<AudioParameters>) => {
  const existing = audioKeyframeAtTime(frames, time);
  return existing
    ? frames.map((frame) => frame === existing ? { ...frame, ...patch, time } : frame).sort((left, right) => left.time - right.time)
    : [...frames, { time, ...patch }].sort((left, right) => left.time - right.time);
};

export const clampAudioValue = (channel: AudioChannel, value: number, duration: number) => channel === "volumeDb"
  ? Math.min(12, Math.max(-60, value))
  : Math.min(Math.max(0, duration), Math.max(0, value));

export const interpolateAudioParameters = (base: Partial<AudioParameters> | undefined, frames: readonly AudioKeyframe[] | undefined, time: number, duration: number): AudioParameters => {
  const result = { ...defaultAudioParameters, ...base };
  const visible = visibleAudioKeyframes(frames, duration);
  for (const channel of audioChannels) {
    const points = visible.filter((frame) => frame[channel] !== undefined).map((frame) => ({ time: frame.time, value: clampAudioValue(channel, frame[channel]!, duration) }));
    if (!points.length) continue;
    if (points[0].time > 1e-4) points.unshift({ time: 0, value: clampAudioValue(channel, result[channel], duration) });
    const nextIndex = points.findIndex((point) => point.time >= time - 1e-4);
    if (nextIndex <= 0) result[channel] = (points[nextIndex] ?? points[points.length - 1]).value;
    else {
      const previous = points[nextIndex - 1];
      const next = points[nextIndex];
      const ratio = Math.max(0, Math.min(1, (time - previous.time) / (next.time - previous.time)));
      result[channel] = previous.value + (next.value - previous.value) * ratio;
    }
  }
  result.fadeIn = Math.min(result.fadeIn, duration);
  result.fadeOut = Math.min(result.fadeOut, duration);
  return result;
};

export const audioFadeGainAtTime = (parameters: AudioParameters, localTime: number, duration: number) => {
  const fadeInGain = parameters.fadeIn > 0 ? Math.min(1, Math.max(0, localTime / parameters.fadeIn)) : 1;
  const fadeOutGain = parameters.fadeOut > 0 ? Math.min(1, Math.max(0, (duration - localTime) / parameters.fadeOut)) : 1;
  return Math.min(fadeInGain, fadeOutGain);
};

export const audioGainAtTime = (parameters: AudioParameters, localTime: number, duration: number) =>
  10 ** (parameters.volumeDb / 20) * audioFadeGainAtTime(parameters, localTime, duration);
