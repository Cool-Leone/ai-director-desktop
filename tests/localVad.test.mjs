import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';

const root = path.resolve('src-tauri/binaries');
const ffmpeg = path.join(root, 'ffmpeg.exe');
const runtime = path.join(root, 'transnetv2');
const speech = path.resolve('tests/fixtures/vad-zh.flac');
const run = args => execFileSync(ffmpeg, ['-v', 'error', ...args], { windowsHide: true });
const detect = source => {
  const output = execFileSync(path.join(runtime, 'python/python.exe'), [path.join(runtime, 'detect_vad.py'), '--ffmpeg', ffmpeg, '--source', source], { windowsHide: true, env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' }, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
  const result = output.trim().split(/\r?\n/).map(line => JSON.parse(line)).find(r => r.stage === 'result');
  assert.ok(result); return result;
};

test('bundled Silero detects Chinese speech and preserves delayed audio timestamps in MP4 and MP3', {timeout:60000}, () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aidy-vad-test-'));
  try {
    const baseline = detect(speech);
    assert.equal(baseline.audioPresent, true);
    assert.ok(baseline.speech.length >= 2);
    assert.ok(Math.max(...baseline.probabilities) > .9);
    const mp3 = path.join(directory, 'voice.mp3');
    run(['-i', speech, '-c:a', 'libmp3lame', '-y', mp3]);
    const compressed = detect(mp3);
    assert.ok(Math.abs(compressed.speech[0].start - baseline.speech[0].start) < .15);
    const delayed = path.join(directory, 'delayed.mp4');
    run(['-f', 'lavfi', '-i', 'color=s=160x90:r=24:d=16', '-itsoffset', '2.5', '-i', speech, '-map', '0:v', '-map', '1:a', '-c:v', 'libx264', '-c:a', 'aac', '-y', delayed]);
    const result = detect(delayed);
    assert.ok(Math.abs(result.speech[0].start - baseline.speech[0].start - 2.5) < .15, JSON.stringify(result.speech));
    assert.ok(result.probabilities.slice(0, 70).every(p => p < .1));
    assert.ok(Math.abs(result.duration - baseline.duration - 2.5) < .15);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('no audio and all silence return explicit valid states without hallucinated speech', {timeout:60000}, () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aidy-vad-silence-'));
  try {
    const video = path.join(directory, 'silent.mp4');
    run(['-f', 'lavfi', '-i', 'color=s=160x90:r=24:d=1', '-an', '-c:v', 'libx264', '-y', video]);
    const absent = detect(video);
    assert.equal(absent.audioPresent, false);
    assert.deepEqual(absent.probabilities, []);
    const wav = path.join(directory, 'silence.wav');
    run(['-f', 'lavfi', '-i', 'anullsrc=r=16000:cl=mono', '-t', '2', '-y', wav]);
    const silent = detect(wav);
    assert.equal(silent.audioPresent, true);
    assert.deepEqual(silent.speech, []);
    assert.ok(silent.probabilities.every(p => p < .1));
    const tone = path.join(directory, 'tone.wav');
    run(['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=16000:duration=2', '-y', tone]);
    assert.deepEqual(detect(tone).speech, []);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});
