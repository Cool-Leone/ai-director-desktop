import assert from 'node:assert/strict';
import test from 'node:test';
import { audioWaveformPeaks, waveformAmplitude } from '../src/audioWaveform.ts';

const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-6, `${actual} != ${expected}`);
const waveform = { peaks: new Float32Array(100).fill(.8), duration: 10 };
const amplitude = (time, options = {}) => waveformAmplitude(waveform, { from: time / 10, to: time / 10, duration: 10, ...options });

test('files retain absolute amplitudes and narrow transient peaks in either channel', () => {
  const quiet = audioWaveformPeaks([new Float32Array([.05, -.1, .05, 0])], 2);
  const loud = audioWaveformPeaks([new Float32Array([.4, -.8, .4, 0])], 2);
  near(loud[0] / quiet[0], 8);
  near(loud[1] / quiet[1], 8);
  const samples = new Float32Array(1024);
  samples[511] = -.9;
  const peaks = audioWaveformPeaks([new Float32Array(1024), samples], 2);
  near(peaks[0], .9);
  near(peaks[1], 0);
});

test('waveform reflects volume reductions, boosts and independent keyframes', () => {
  near(amplitude(5, { parameters: { volumeDb: -6, fadeIn: 0, fadeOut: 0 } }), .8 * 10 ** (-6 / 20));
  near(amplitude(5, { parameters: { volumeDb: 6, fadeIn: 0, fadeOut: 0 } }), .8 * 10 ** (6 / 20));
  const keyframes = [{ time: 0, volumeDb: -12 }, { time: 8, volumeDb: 0 }];
  near(amplitude(4, { keyframes }), .8 * 10 ** (-6 / 20));
  near(amplitude(8, { keyframes }), .8);
});

test('fades change amplitudes once and keyframed fades use local clip time', () => {
  const parameters = { volumeDb: -6, fadeIn: 2, fadeOut: 2 };
  near(amplitude(0, { parameters }), 0);
  near(amplitude(1, { parameters }), .4 * 10 ** (-6 / 20));
  near(amplitude(5, { parameters }), .8 * 10 ** (-6 / 20));
  near(amplitude(9, { parameters }), .4 * 10 ** (-6 / 20));
  near(amplitude(10, { parameters }), 0);
  near(amplitude(1, { keyframes: [{ time: 0, fadeIn: 4 }, { time: 2, fadeIn: 0 }] }), .4);
});

test('trimmed, sped-up and reversed clips map to the correct source audio', () => {
  const source = { peaks: Float32Array.from([.1, .2, .3, .4, .5, .6, .7, .8, .9, 1]), duration: 10 };
  const options = { from: 0, to: .1, duration: 2, sourceStart: 4, sourceDuration: 4 };
  near(waveformAmplitude(source, options), .5);
  near(waveformAmplitude(source, { ...options, reverse: true }), .8);
  near(waveformAmplitude(source, { ...options, from: .5, to: .6 }), .7);
  near(waveformAmplitude(source, { ...options, sourceStart: 12 }), 0);
});

test('silence stays silent and missing metadata uses decoded duration', () => {
  near(waveformAmplitude({ peaks: new Float32Array(10), duration: 10 }, { from: 0, to: 1, duration: 10 }), 0);
  near(amplitude(5), .8);
  near(waveformAmplitude({ peaks: new Float32Array(0), duration: 0 }, { from: 0, to: 1, duration: 10 }), 0);
});
