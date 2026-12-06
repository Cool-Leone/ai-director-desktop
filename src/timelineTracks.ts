import type { AudioKeyframe } from "./audioKeyframes.ts";
import type { VideoEffects } from "./videoEffects.ts";

export type VideoClipPlacement = VideoEffects & { start: number; track: number; sourceStartFrame?: number; sourceFrameCount?: number; duration?: number; flipHorizontal?: boolean; flipVertical?: boolean; reverse?: boolean; audioDetached?: boolean; volumeDb?: number; fadeIn?: number; fadeOut?: number; audioKeyframes?: AudioKeyframe[] };
export type VideoTrackSettings = { locked?: boolean; hidden?: boolean; muted?: boolean };

type VideoTrackTimeline = {
  assetIds: string[];
  videoClipPlacements?: Record<string, VideoClipPlacement>;
  videoTrackCount?: number;
  videoTrackSettings?: Record<number, VideoTrackSettings>;
  videoSoloTrack?: number | null;
};

export function restoreVideoClipAudio(timeline: VideoTrackTimeline, clipId: string) {
  const placement = timeline.videoClipPlacements?.[clipId];
  if (!placement?.audioDetached) return null;
  return { videoClipPlacements: { ...timeline.videoClipPlacements, [clipId]: { ...placement, audioDetached: false } } };
}

export const videoTrackOf = (timeline: VideoTrackTimeline, assetId: string) => {
  const track = timeline.videoClipPlacements?.[assetId]?.track;
  return typeof track === "number" && Number.isInteger(track) && track >= 0 ? track : 0;
};

export const removeVideoTrack = (timeline: VideoTrackTimeline, track: number, trackCount: number) => {
  if (!Number.isInteger(track) || track <= 0 || track >= trackCount) return null;
  const removedAssetIds = timeline.assetIds.filter((id) => videoTrackOf(timeline, id) === track);
  const removed = new Set(removedAssetIds);
  const videoTrackSettings: Record<number, VideoTrackSettings> = {};
  for (const [index, value] of Object.entries(timeline.videoTrackSettings ?? {})) {
    const oldTrack = Number(index);
    if (oldTrack !== track) videoTrackSettings[oldTrack > track ? oldTrack - 1 : oldTrack] = value;
  }
  const videoClipPlacements = Object.fromEntries(Object.entries(timeline.videoClipPlacements ?? {})
    .filter(([id]) => !removed.has(id))
    .map(([id, placement]) => [id, placement.track > track ? { ...placement, track: placement.track - 1 } : placement]));
  return {
    removedAssetIds,
    changes: {
      assetIds: timeline.assetIds.filter((id) => !removed.has(id)),
      videoClipPlacements,
      videoTrackCount: trackCount - 1,
      videoTrackSettings,
      videoSoloTrack: timeline.videoSoloTrack === track ? null
        : timeline.videoSoloTrack != null && timeline.videoSoloTrack > track ? timeline.videoSoloTrack - 1 : timeline.videoSoloTrack,
    },
  };
};
