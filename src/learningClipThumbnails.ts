import { convertFileSrc, invoke } from "@tauri-apps/api/core";

// Limit decoding work when a video contains many shots.
const queues = [Promise.resolve(), Promise.resolve()];
const pending = new Map<string, Promise<string>>();
let nextQueue = 0;

export function learningClipThumbnail(path: string, time: number): Promise<string> {
  const key = JSON.stringify([path, time]);
  const existing = pending.get(key);
  if (existing) return existing;
  const index = nextQueue++ % queues.length;
  const result = queues[index].then(() => invoke<string>("generate_video_thumbnail", { path, time })).then(convertFileSrc);
  pending.set(key, result);
  queues[index] = result.then(() => { pending.delete(key); }, () => { pending.delete(key); });
  return result;
}
