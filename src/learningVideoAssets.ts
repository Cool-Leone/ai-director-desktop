import type { LearningReferenceVideo } from './LearningVideoEditor';

type VideoAsset = { id: string; kind: 'image' | 'video' | 'audio'; name: string; url: string; source: string; prompt: string; localPath?: string; originalPath?: string; byteSize?: number; sourceAssetId?: string; libraryCategory?: 'import' | 'other' };
const pathKey = (path: string) => /^[a-z]:[\\/]/i.test(path) ? path.replace(/\\/g, '/').toLowerCase() : path;
export function referenceVideoAsset<T extends VideoAsset>(assets: T[], video: LearningReferenceVideo) {
  const keys = new Set([video.path, video.originalPath].filter(Boolean).map(pathKey));
  return assets.find(asset => asset.kind === 'video' && [asset.localPath, asset.originalPath, asset.url].some(path => path && keys.has(pathKey(path))));
}
export function archiveLearningVideos<T extends VideoAsset>(assets: T[], videos: LearningReferenceVideo[]): T[] {
  let next = assets;
  for (const video of videos) {
    if (video.path && !referenceVideoAsset(next, video)) {
      next = [...next, { id: `learning-reference:${pathKey(video.path)}`, kind: 'video', name: video.name,
        url: video.path, localPath: video.path, originalPath: video.path, byteSize: video.byteSize,
        source: '参考视频导入', prompt: '', libraryCategory: 'other',
      } as T];
    }
    for (const clip of video.clips ?? []) {
      const key = pathKey(clip.path);
      if (next.some(asset => asset.kind === 'video' && [asset.localPath, asset.originalPath, asset.url].some(path => path && pathKey(path) === key))) continue;
      next = [...next, { id: `learning-clip:${key}`, kind: 'video', name: `${video.name.replace(/\.[^.]+$/, '')}_镜头${String(clip.shot).padStart(3, '0')}.mp4`,
        url: clip.path, localPath: clip.path, originalPath: clip.path, byteSize: clip.byteSize,
        source: 'TransNetV2 分镜片段', prompt: '', sourceAssetId: referenceVideoAsset(next, video)?.id,
      } as T];
    }
  }
  return next;
}
