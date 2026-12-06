import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { LearningReferenceVideo } from './LearningVideoEditor';
import type { GroupDurationLimit } from './learningShotGrouping';
import { automaticGroupRanges, type SpeechDetection } from './learningAutomaticGrouping';

export async function proposeAutomaticGrouping(projectId: string, reference: LearningReferenceVideo, signal: AbortSignal, progress: (message: string) => void, maxDuration: GroupDurationLimit = 15) {
  const check = () => { if (signal.aborted) throw Error('已停止自动合并。'); };
  check();
  const jobId = `vad-${crypto.randomUUID()}`;
  const stop = () => { void invoke('cancel_learning_video_clips', { jobId }).catch(() => undefined); };
  const unlisten = await listen<{ jobId: string; message: string; completed: number; total: number }>('learning-clips-progress', ({ payload }) => {
    if (payload.jobId === jobId && !signal.aborted) progress(`${payload.message}${payload.total ? ` ${Math.round(payload.completed / payload.total * 100)}%` : ''}`);
  });
  try {
    check(); signal.addEventListener('abort', stop, { once: true });
    progress('正在本地分析人声与停顿…');
    const result = await invoke<SpeechDetection>('detect_learning_video_speech', { input: { projectId, path: reference.path, jobId } });
    check(); progress(`正在结合原分镜边界优化 4–${maxDuration} 秒分组…`);
    return automaticGroupRanges(reference, result, maxDuration);
  } finally { unlisten(); signal.removeEventListener('abort', stop); }
}
