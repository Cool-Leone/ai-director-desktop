import { useEffect, useRef, useState } from "react";
import { audioWaveformPeaks, waveformAmplitude, type AudioWaveform } from "./audioWaveform";
import { defaultAudioParameters, type AudioKeyframe, type AudioParameters } from "./audioKeyframes";

const cache = new Map<string, AudioWaveform | null>();
const pending = new Map<string, Promise<AudioWaveform | null>>();

function loadWaveform(source: string): Promise<AudioWaveform | null> {
  if (cache.has(source)) return Promise.resolve(cache.get(source)!);
  const existing = pending.get(source);
  if (existing) return existing;
  const job = (async () => {
    const response = await fetch(source);
    if (!response.ok) throw new Error(`无法读取音轨：${response.status}`);
    const context = new AudioContext();
    try {
      const audio = await context.decodeAudioData(await response.arrayBuffer());
      return { duration: audio.duration, peaks: audioWaveformPeaks(Array.from({ length: audio.numberOfChannels }, (_, channel) => audio.getChannelData(channel))) };
    } finally { void context.close(); }
  })().catch(() => null).then(waveform => {
    pending.delete(source);
    cache.set(source, waveform);
    if (cache.size > 24) cache.delete(cache.keys().next().value!);
    return waveform;
  });
  pending.set(source, job);
  return job;
}

export function EditClipWaveform({ source, width, start, scrollLeft, viewportWidth, duration, sourceStart = 0, sourceDuration, parameters = defaultAudioParameters, keyframes, reverse, mask }: {
  source: string; width: number; start: number; scrollLeft: number; viewportWidth: number; duration: number;
  sourceStart?: number; sourceDuration?: number; parameters?: AudioParameters; keyframes?: AudioKeyframe[]; reverse?: boolean; mask?: string;
}) {
  const [waveform, setWaveform] = useState<AudioWaveform | null>(() => cache.get(source) ?? null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const visibleStart = Math.max(0, Math.floor(scrollLeft - start - 54));
  const visibleEnd = Math.min(width, Math.ceil(scrollLeft - start + viewportWidth + 54));
  const visibleWidth = Math.max(0, visibleEnd - visibleStart);
  const frameSignature = JSON.stringify(keyframes ?? []);
  useEffect(() => {
    let active = true;
    setWaveform(cache.get(source) ?? null);
    if (visibleWidth > 0) void loadWaveform(source).then(loaded => { if (active) setWaveform(loaded); });
    return () => { active = false; };
  }, [source, visibleWidth > 0]);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || visibleWidth <= 0) return;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.round(visibleWidth * ratio));
    canvas.height = Math.round(12 * ratio);
    const context = canvas.getContext("2d");
    if (!context) return;
    context.scale(ratio, ratio);
    context.fillStyle = "#a3a3a3";
    context.fillRect(0, 10, visibleWidth, 1);
    if (!waveform || width <= 0) return;
    for (let x = 0; x < visibleWidth; x += 2) {
      const amplitude = waveformAmplitude(waveform, {
        from: (visibleStart + x) / width, to: (visibleStart + x + 2) / width,
        duration, sourceStart, sourceDuration, parameters, keyframes, reverse,
      });
      // A fixed linear scale preserves cross-file comparisons, including quiet
      // sounds. Fractional heights avoid inflating every small peak to 1 pixel.
      const height = Math.min(1, amplitude) * 9;
      if (height < .01) continue;
      context.fillStyle = amplitude > 1 ? "#c0c0c0" : "#a3a3a3";
      context.fillRect(x, 10 - height, 1.5, height);
    }
  }, [waveform, visibleStart, visibleWidth, width, duration, sourceStart, sourceDuration, reverse, parameters.volumeDb, parameters.fadeIn, parameters.fadeOut, frameSignature]);
  return <span className="edit-clip-waveform" aria-hidden="true" style={mask ? { maskImage: mask, WebkitMaskImage: mask } : undefined}><canvas ref={canvasRef} style={{ left: visibleStart, width: visibleWidth }} /></span>;
}
