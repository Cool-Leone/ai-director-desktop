import type { VideoResolution } from "./VideoGenerationSettings";

export type GradioVideoRatio = "16:9" | "9:16" | "21:9";
export type GradioVideoEngine = "selflift" | "continuum";
export type GradioVideoSettings = { ratio: GradioVideoRatio; sizeIndex: number; steps: number; engine: GradioVideoEngine; lowresScale: number; transitionStep: number };
export const gradioVideoMaxPixels = 1344 * 768;
export const gradioVideoDefaultSteps = 6;
export const gradioVideoDefaultTransitionStep = 5;
export const gradioVideoDefaultLowresScale = 0.5;
export const gradioVideoMaxSteps = 10000;

// Legacy preset list kept for compatibility with older saved projects.
// MiniMax-H3 uses dimensions aligned to 32 pixels, so ratios are approximate.
const landscapeSizes = [
  { width: 864, height: 480 },
  { width: 960, height: 544 },
  { width: 1056, height: 608 },
  { width: 1152, height: 640 },
  { width: 1216, height: 672 },
  { width: 1280, height: 736 },
  { width: 1344, height: 768 },
];

export const gradioVideoSizes: Record<GradioVideoRatio, { width: number; height: number }[]> = {
  "16:9": landscapeSizes,
  "9:16": landscapeSizes.map(({ width, height }) => ({ width: height, height: width })),
  "21:9": [
    { width: 992, height: 416 },
    { width: 1120, height: 480 },
    { width: 1216, height: 512 },
    { width: 1344, height: 576 },
    { width: 1408, height: 608 },
    { width: 1504, height: 640 },
    { width: 1536, height: 672 },
  ],
};

/**
 * Fixed semantic resolution tiers for MiniMax-H3.
 * Every size is 32-pixel aligned and stays within 1344 x 768 pixels.
 * 1080p is capped to the provider's maximum legal area.
 */
export const gradioVideoSizeByResolution: Record<GradioVideoRatio, Record<VideoResolution, { width: number; height: number }>> = {
  "16:9": {
    auto: { width: 960, height: 544 },
    "480p": { width: 864, height: 480 },
    "720p": { width: 1344, height: 768 },
    "1080p": { width: 1344, height: 768 },
  },
  "9:16": {
    auto: { width: 544, height: 960 },
    "480p": { width: 480, height: 864 },
    "720p": { width: 768, height: 1344 },
    "1080p": { width: 768, height: 1344 },
  },
  "21:9": {
    auto: { width: 1120, height: 480 },
    "480p": { width: 992, height: 416 },
    "720p": { width: 1536, height: 672 },
    "1080p": { width: 1536, height: 672 },
  },
};

export function normalizedGradioVideoRatio(ratio?: string): GradioVideoRatio {
  return ratio === "9:16" || ratio === "21:9" ? ratio : "16:9";
}

export function gradioVideoSize(ratio: string, resolution: VideoResolution) {
  const selected = normalizedGradioVideoRatio(ratio);
  return gradioVideoSizeByResolution[selected][resolution] ?? gradioVideoSizeByResolution[selected].auto;
}

/** Sampling is a fixed recipe now; saved legacy values are ignored. */
export function normalizeGradioVideoSettings(ratio?: string, _sizeIndex?: number, _steps?: number, _engine?: string, _lowresScale?: number, _transitionStep?: number): GradioVideoSettings {
  return {
    ratio: normalizedGradioVideoRatio(ratio),
    sizeIndex: 1,
    steps: gradioVideoDefaultSteps,
    engine: "selflift",
    lowresScale: gradioVideoDefaultLowresScale,
    transitionStep: gradioVideoDefaultTransitionStep,
  };
}

export function gradioVideoRequestSettings(apiFormat: string, settings: GradioVideoSettings, resolution: VideoResolution = "auto") {
  if (apiFormat !== "gradio-minimax-h3") return {};
  const normalized = normalizeGradioVideoSettings(settings.ratio);
  return {
    aspectRatio: normalized.ratio,
    ...gradioVideoSize(normalized.ratio, resolution),
    steps: normalized.steps,
    engine: normalized.engine,
    lowresScale: normalized.lowresScale,
    transitionStep: normalized.transitionStep,
  };
}
