import type { AiRequestLogEntry } from "./requestLogs";

export type StoryboardVideoResult = { entry: AiRequestLogEntry; videos: { localPath: string; sourceUrl?: string }[]; prompt: string };

// A completed request is a durable receipt, independent of the workspace that
// submitted it. Never submit a new generation when restoring its local files.
export function pendingStoryboardVideoResults(entries: AiRequestLogEntry[], projectId: string, applied: string[] = []): StoryboardVideoResult[] {
  const handled = new Set(applied);
  return entries.filter(entry => entry.projectId === projectId && entry.command === "generate_test_video" && entry.status === "success"
    && entry.chapterId && entry.shotId && entry.response && !handled.has(entry.id))
    .sort((a, b) => (a.finishedAtIso ?? a.createdAtIso ?? "").localeCompare(b.finishedAtIso ?? b.createdAtIso ?? ""))
    .flatMap(entry => {
      try {
        const result: unknown = JSON.parse(entry.response!);
        if (!Array.isArray(result) || !result.length || !result.every(video => video && typeof video.localPath === "string" && video.localPath.trim())) return [];
        const input = (entry.request as { input?: { prompt?: unknown } })?.input;
        return [{ entry, videos: result, prompt: typeof input?.prompt === "string" ? input.prompt : "" }];
      } catch { return []; }
    });
}
