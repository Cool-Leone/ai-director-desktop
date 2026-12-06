"""Offline Silero VAD. Uses the bundled ONNX CPU runtime, never downloads models."""
import argparse
from contextlib import nullcontext
import json
import os
from pathlib import Path
import subprocess
import tempfile

import numpy as np
import onnxruntime as ort

ort.disable_telemetry_events()
FLAGS = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
RATE = 16000
WINDOW = 512


def emit(**value):
    print(json.dumps(value, ensure_ascii=True, allow_nan=False), flush=True)


def speech_intervals(probabilities, duration):
    """Hysteresis avoids splitting a word on one low-confidence inference frame."""
    intervals = []
    start = None
    silence = None
    for index, probability in enumerate(probabilities):
        time = index * WINDOW / RATE
        if probability >= .5:
            if start is None:
                start = time
            silence = None
        elif start is not None and probability < .35:
            if silence is None:
                silence = time
            if time - silence >= .16:
                if silence - start >= .25:
                    intervals.append({"start": max(0., start - .08), "end": min(duration, silence + .08)})
                start, silence = None, None
    if start is not None and duration - start >= .25:
        intervals.append({"start": max(0., start - .08), "end": duration})
    merged = []
    for item in intervals:
        if merged and item["start"] <= merged[-1]["end"]:
            merged[-1]["end"] = max(merged[-1]["end"], item["end"])
        else:
            merged.append(item)
    return merged


def detect(ffmpeg, source, model, work_directory=None):
    emit(stage="decode", message="正在解码 16kHz 单声道音频…")
    probe = subprocess.run([ffmpeg, "-hide_banner", "-nostdin", "-i", source], capture_output=True, creationflags=FLAGS)
    description = probe.stderr.decode("utf-8", errors="replace")
    if "Audio:" not in description:
        if "Video:" not in description:
            raise ValueError("无法读取媒体文件")
        emit(stage="result", audioPresent=False, duration=0, step=WINDOW / RATE, probabilities=[], speech=[], detector="Silero VAD 6.2.3")
        return
    options = ort.SessionOptions()
    options.intra_op_num_threads = 1
    options.inter_op_num_threads = 1
    session = ort.InferenceSession(str(model), sess_options=options, providers=["CPUExecutionProvider"])
    # The native job owns its scratch directory so cancellation can also clean it.
    with (nullcontext(work_directory) if work_directory else tempfile.TemporaryDirectory(prefix="aidy-vad-")) as directory:
        raw = Path(directory) / "audio.pcm"
        # Keep source time (including audio starting late); never concatenate VAD chunks.
        decoded = subprocess.run([
            ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin", "-copyts", "-start_at_zero", "-i", source,
            "-map", "0:a:0", "-vn", "-sn", "-dn", "-af", "aresample=16000:async=1:first_pts=0",
            "-ac", "1", "-ar", str(RATE), "-c:a", "pcm_s16le", "-f", "s16le", "-y", str(raw),
        ], capture_output=True, creationflags=FLAGS)
        if decoded.returncode:
            raise ValueError("音频解码失败：" + decoded.stderr.decode("utf-8", errors="replace")[-600:])
        size = raw.stat().st_size // 2
        if not size:
            raise ValueError("音轨没有可读取的采样数据")
        samples = np.memmap(raw, dtype="<i2", mode="r")
        try:
            probabilities = []
            state = np.zeros((2, 1, 128), dtype=np.float32)
            context = np.zeros((1, 64), dtype=np.float32)
            total = (size + WINDOW - 1) // WINDOW
            for index in range(total):
                chunk = samples[index * WINDOW:(index + 1) * WINDOW].astype(np.float32) / 32768.
                if len(chunk) < WINDOW:
                    chunk = np.pad(chunk, (0, WINDOW - len(chunk)))
                chunk = chunk.reshape(1, -1)
                output, state = session.run(None, {"input": np.concatenate((context, chunk), axis=1), "state": state, "sr": np.array(RATE, dtype=np.int64)})
                context = chunk[:, -64:]
                probability = float(output.reshape(-1)[0])
                if not np.isfinite(probability):
                    raise ValueError("VAD 返回无效的人声概率")
                probabilities.append(round(min(1., max(0., probability)), 4))
                if index % 500 == 0:
                    emit(stage="inference", completed=index, total=total)
            duration = size / RATE
            emit(stage="result", audioPresent=True, duration=duration, step=WINDOW / RATE, probabilities=probabilities,
                 speech=speech_intervals(probabilities, duration), detector="Silero VAD 6.2.3")
        finally:
            del samples


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--ffmpeg", required=True)
    parser.add_argument("--source", required=True)
    parser.add_argument("--work-directory")
    args = parser.parse_args()
    try:
        detect(args.ffmpeg, args.source, Path(__file__).with_name("silero_vad.onnx"), args.work_directory)
    except Exception as error:
        emit(stage="error", message=str(error))
        raise SystemExit(1)
