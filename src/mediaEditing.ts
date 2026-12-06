export type MediaEditSettings = {
  start: number; end: number; speed: number; volumeDb: number; fadeIn: number; fadeOut: number;
  rotation: number; flip: boolean; crop: { x: number; y: number; width: number; height: number };
};
export type MediaEditDocument = { sourceId: string; copyId: string; history: MediaEditSettings[]; cursor: number };
export const defaultMediaEditSettings = (duration: number): MediaEditSettings => ({ start: 0, end: duration, speed: 1, volumeDb: 0, fadeIn: 0, fadeOut: 0, rotation: 0, flip: false, crop: { x: 0, y: 0, width: 1, height: 1 } });
export function appendMediaEdit(document: MediaEditDocument, settings: MediaEditSettings): MediaEditDocument {
  return { ...document, history: [...document.history.slice(0, document.cursor + 1), structuredClone(settings)], cursor: document.cursor + 1 };
}
export function mediaEditError(settings: MediaEditSettings, duration: number): string {
  if (!Object.values(settings).filter(value => typeof value === "number").every(value => Number.isFinite(value))) return "请输入有效的数值。";
  if (settings.start < 0 || settings.end > duration + .01 || settings.end - settings.start < .05) return "截取终点须大于起点，且不能超过原始素材时长。";
  if (settings.speed < .25 || settings.speed > 4 || settings.volumeDb < -60 || settings.volumeDb > 12) return "速度范围为 0.25～4 倍，音量范围为 -60～12 dB。";
  const outputDuration = (settings.end - settings.start) / settings.speed;
  if (settings.fadeIn < 0 || settings.fadeOut < 0 || settings.fadeIn + settings.fadeOut > outputDuration) return "淡入与淡出的总时长不能超过编辑后时长。";
  const { x, y, width, height } = settings.crop;
  if (![x, y, width, height].every(Number.isFinite) || x < 0 || y < 0 || width <= 0 || height <= 0 || x + width > 1.00001 || y + height > 1.00001) return "画面裁切区域须位于原始画面内。";
  return "";
}
