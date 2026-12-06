import { audioGainAtTime, defaultAudioParameters, interpolateAudioParameters, type AudioKeyframe, type AudioParameters } from "./audioKeyframes.ts";

export type AudioWaveform = { peaks: Float32Array; duration: number };

// PCM uses the same full-scale amplitude (1) for every file. Do not normalize
// individual files: doing so makes quiet and loud recordings look equally tall.
export function audioWaveformPeaks(channels: readonly Float32Array[], bins = 2048): Float32Array {
  const peaks = new Float32Array(bins);
  for (const samples of channels) {
    for (let bin = 0; bin < bins; bin++) {
      const start = Math.floor(bin * samples.length / bins);
      const end = Math.floor((bin + 1) * samples.length / bins);
      for (let sample = start; sample < end; sample++) {
        const amplitude = Math.abs(samples[sample]);
        if (Number.isFinite(amplitude)) peaks[bin] = Math.max(peaks[bin], amplitude);
      }
    }
  }
  return peaks;
}

export function waveformAmplitude(waveform: AudioWaveform, options: {
  from: number; to: number; duration: number; sourceStart?: number; sourceDuration?: number; reverse?: boolean;
  parameters?: AudioParameters; keyframes?: readonly AudioKeyframe[];
}): number {
  const { peaks } = waveform;
  if (waveform.duration <= 0 || options.duration <= 0 || !peaks.length) return 0;
  const from = Math.max(0, Math.min(1, options.from));
  const to = Math.max(from, Math.min(1, options.to));
  const sourceStart = options.sourceStart ?? 0;
  const sourceDuration = options.sourceDuration ?? options.duration;
  const sourceFrom = sourceStart + (options.reverse ? 1 - to : from) * sourceDuration;
  const sourceTo = sourceStart + (options.reverse ? 1 - from : to) * sourceDuration;
  if (sourceTo <= 0 || sourceFrom >= waveform.duration) return 0;
  const first = Math.max(0, Math.floor(sourceFrom / waveform.duration * peaks.length));
  const end = Math.min(peaks.length, Math.max(first + 1, Math.ceil(sourceTo / waveform.duration * peaks.length)));
  let amplitude = 0;
  for (let bin = first; bin < end; bin++) amplitude = Math.max(amplitude, peaks[bin]);
  const localTime = (from + to) / 2 * options.duration;
  const parameters = interpolateAudioParameters(options.parameters ?? defaultAudioParameters, options.keyframes, localTime, options.duration);
  return amplitude * audioGainAtTime(parameters, localTime, options.duration);
}
