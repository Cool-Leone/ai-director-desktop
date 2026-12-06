"""TransNetV2 ONNX inference. Raw RGB and source frame PTS come from FFmpeg.

The window/padding contract follows soCzech/TransNetV2 inference/transnetv2.py.
No screenshots, resampled frame rates, or Python installation are required.
"""
import argparse
import json
import os
import re
import subprocess
import tempfile
from pathlib import Path

import numpy as np
import onnxruntime as ort

ort.disable_telemetry_events()

FLAGS = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0


def emit(**values):
    print(json.dumps(values, ensure_ascii=True), flush=True)


def boundary_frames(scores, frames=None, threshold=0.5):
    """Collapse adjacent transition predictions to one boundary at the midpoint."""
    boundaries = []
    start = None
    for index in range(len(scores) + 1):
        active = index < len(scores) and scores[index] > threshold
        if active and start is None:
            start = index
        elif not active and start is not None:
            cut = (start + index) // 2
            # Single-frame predictions can label the last frame of the old shot.
            # Refine hard cuts by the strongest adjacent-frame jump nearby;
            # gradual transitions retain the midpoint policy.
            if frames is not None and index - start <= 4:
                candidates = list(range(max(1, start - 2), min(len(scores), index + 3)))
                differences = [float(np.mean(np.abs(frames[i].astype(np.float32) - frames[i - 1].astype(np.float32)))) for i in candidates]
                if differences and max(differences) > max(20.0, float(np.median(differences)) * 2):
                    cut = candidates[int(np.argmax(differences))]
            if 0 < cut < len(scores):
                boundaries.append((cut, float(max(scores[start:index]))))
            start = None
    return boundaries


def detect(ffmpeg, source, model):
    options = ort.SessionOptions()
    options.intra_op_num_threads = max(1, min(4, os.cpu_count() or 1))
    options.inter_op_num_threads = 1
    session = ort.InferenceSession(str(model), sess_options=options, providers=["CPUExecutionProvider"])
    timestamps, frame_durations = [], []
    time_base = None
    errors = []
    with tempfile.TemporaryFile() as raw:
        process = subprocess.Popen([
            ffmpeg, "-hide_banner", "-nostdin", "-nostats", "-copyts", "-start_at_zero", "-i", source,
            "-map", "0:v:0", "-an", "-sn", "-dn", "-vf", "scale=48:27,showinfo",
            "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1",
        ], stdout=raw, stderr=subprocess.PIPE, creationflags=FLAGS)
        for raw_line in process.stderr:
            line = raw_line.decode("utf-8", errors="replace")
            config = re.search(r"config in time_base:\s*(\d+)/(\d+)", line)
            if config:
                time_base = int(config.group(1)) / int(config.group(2))
            match = re.search(r"\bn:\s*(\d+).*?pts_time:([-+\d.eE]+)", line)
            if match:
                if int(match.group(1)) != len(timestamps):
                    process.kill()
                    raise RuntimeError("Video frame timestamp sequence is incomplete")
                pts = re.search(r"\bpts:\s*(-?\d+)\s", line)
                timestamps.append(int(pts.group(1)) * time_base if pts and time_base else float(match.group(2)))
                length = re.search(r"duration_time:([-+\d.eE]+)", line)
                frame_durations.append(float(length.group(1)) if length else 0.0)
                if len(timestamps) % 500 == 0:
                    emit(stage="decode", completed=len(timestamps))
            errors.append(line)
            errors = errors[-12:]
        if process.wait() != 0:
            raise RuntimeError("Video decode failed: " + "".join(errors)[-1200:])
        count = len(timestamps)
        if not count or raw.tell() != count * 27 * 48 * 3:
            raise RuntimeError("Video frames and timestamps do not match")
        if any(not np.isfinite(t) for t in timestamps) or any(b <= a for a, b in zip(timestamps, timestamps[1:])):
            raise RuntimeError("Video frame timestamps are invalid")
        scores = np.empty(count, dtype=np.float32)
        # Map the temporary file so long videos do not require loading every frame into RAM.
        frames = np.memmap(raw, dtype=np.uint8, mode="r", shape=(count, 27, 48, 3))
        try:
            for start in range(0, count, 50):
                indices = np.clip(np.arange(start - 25, start + 75), 0, count - 1)
                window = np.ascontiguousarray(frames[indices][None])
                logits = session.run(["single_frame_predictions"], {"frames": window})[0][0, 25:75, 0]
                size = min(50, count - start)
                scores[start:start + size] = 1.0 / (1.0 + np.exp(-np.clip(logits[:size], -80, 80)))
                emit(stage="detect", completed=min(start + 50, count), total=count)
            boundaries = boundary_frames(scores, frames)
        finally:
            del frames
    duration = timestamps[-1] + (frame_durations[-1] or (timestamps[-1] - timestamps[-2] if count > 1 else 1 / 25))
    # FFmpeg 6 showinfo lacks duration_time; container duration is supplied by the Rust caller.
    emit(stage="result", frameCount=count, duration=duration,
         boundaries=[{"time": timestamps[index], "frame": index, "confidence": confidence}
                     for index, confidence in boundaries])


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--ffmpeg", required=True)
    parser.add_argument("--source", required=True)
    args = parser.parse_args()
    try:
        detect(args.ffmpeg, args.source, Path(__file__).with_name("transnetv2.onnx"))
    except Exception as error:
        emit(stage="error", message=str(error))
        raise SystemExit(1)
