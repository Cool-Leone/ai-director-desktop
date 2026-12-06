import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { LearningVideoShot, LearningVideoClip } from "./LearningVideoEditor";

export type ClipExtraction = { duration: number; shots: LearningVideoShot[]; clips: LearningVideoClip[]; detector: string };
export async function runLearningClipJob(command: "detect_learning_video_clips" | "render_learning_video_clips", projectId: string, path: string, signal: AbortSignal, progress: (message: string) => void, ranges?: LearningVideoShot[]) {
  if (signal.aborted) throw Error("已停止分镜处理。");
  const jobId = `clips-${crypto.randomUUID()}`;
  const stop = () => { void invoke("cancel_learning_video_clips", { jobId }).catch(() => undefined); };
  const unlisten = await listen<{ jobId: string; message: string; completed: number; total: number }>("learning-clips-progress", ({ payload }) => {
    if (payload.jobId === jobId && !signal.aborted) progress(`${payload.message}${payload.total && !payload.message.includes(" / ") ? ` ${payload.completed} / ${payload.total}` : ""}`);
  });
  if (signal.aborted) { unlisten(); throw Error("已停止分镜处理。"); }
  signal.addEventListener("abort", stop, { once: true });
  try {
    const pending = invoke<ClipExtraction>(command, { input: { projectId, path, jobId, ranges } });
    if (signal.aborted) stop();
    const result = await pending;
    if (signal.aborted) throw Error("已停止分镜处理，现有片段已保留。");
    return result;
  } finally { unlisten(); signal.removeEventListener("abort", stop); }
}
