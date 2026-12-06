export const imageRatioOptions = ["", "9:16", "2:3", "3:4", "1:1", "4:3", "21:9", "16:9"];
export const imageQualityOptions = ["", "1K", "2K", "4K"] as const;
export type ImageSizeOption = typeof imageQualityOptions[number];
export type ImageGenerationParameters = { ratio: string; imageSize: ImageSizeOption };
export const canvasImageSettingsEvent = "aidy:canvas-image-settings";
