export type StoryboardReferenceMedia = {
  id: string; name: string; kind: "image" | "video" | "audio";
  url: string; originalPath?: string; localPath?: string; thumbnailPath?: string;
};

export type ReferenceCanvasGenerationType = "image-generation" | "video-generation" | "audio-generation";
export type ReferenceImageProvider = { id: string; name: string; model?: string; configured: boolean };
export type ReferenceAudioProvider = { id: string; name: string; model?: string; audioApiFormat?: string; localUnified?: boolean };
export type ReferenceCanvasItem = { id: string; x: number; y: number; assetId?: string; referenceNodeIds?: Record<string, string>; scale?: number; type?: ReferenceCanvasGenerationType | "text"; prompt?: string; text?: string; label?: string; providerId?: string; model?: string; aspect?: string; resolution?: string; duration?: string; durationSpecified?: boolean; gradioRatio?: string; gradioSizeIndex?: number; gradioSteps?: number; gradioEngine?: string; gradioLowresScale?: number; gradioTransitionStep?: number; voice?: string; audioFormat?: "wav" | "mp3" | "ogg_opus"; audioSampleRate?: number; audioSpeechRate?: number; audioLoudnessRate?: number; audioPitchRate?: number; audioSpeaker?: string; musicLyrics?: string; musicAudioPath?: string; musicMode?: "song" | "instrumental" | "cover"; musicDuration?: number; musicSeed?: number; musicSteps?: number; musicTokens?: number; musicDurationMode?: "auto" | "manual"; musicTokensMode?: "auto" | "manual"; referenceIds?: string[]; inputNodeIds?: string[]; generatedImagePath?: string; generatedVideoPath?: string; generatedVideoHistory?: { path: string; createdAt: number }[]; generatedAudioPath?: string };
export type ReferenceCanvas2d = { items: ReferenceCanvasItem[]; view: { x: number; y: number; zoom: number }; hiddenIds?: string[]; updatedAt?: number };
export type CanvasVideoImageInput = { id: string; name: string; path: string };
export type CanvasAssetCategory = "character" | "scene" | "prop" | "audio" | "edit" | "other";
