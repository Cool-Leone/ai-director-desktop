export type CanvasPixelSize = { width: number; height: number };
export type EditClipTransform = { fit?: "cover" | "contain"; scale?: number; scaleX?: number; scaleY?: number; linked?: boolean; positionUnit?: "px" | "percent"; rotation?: number; x: number; y: number };
export type ClipTransform = { fit: "cover" | "contain"; scaleX: number; scaleY: number; linked: boolean; positionUnit: "px"; rotation: number; x: number; y: number };

export const defaultClipTransform: ClipTransform = { fit: "cover", scaleX: 1, scaleY: 1, linked: true, positionUnit: "px", rotation: 0, x: 0, y: 0 };
const clampScale = (scale: number | undefined) => Number.isFinite(scale) ? Math.max(0.25, Math.min(4, scale!)) : 1;

export const normalizeClipTransform = (transform?: Partial<EditClipTransform>, canvas: CanvasPixelSize = { width: 1920, height: 1080 }): ClipTransform => ({
  // Saved transforms used contain before fit was selectable; retain their composition.
  fit: transform?.fit ?? (transform ? "contain" : "cover"),
  scaleX: clampScale(transform?.scaleX ?? transform?.scale),
  scaleY: clampScale(transform?.scaleY ?? transform?.scale),
  linked: transform?.linked ?? true,
  positionUnit: "px",
  rotation: Number.isFinite(transform?.rotation) ? Math.round(transform!.rotation!) : 0,
  x: Number.isFinite(transform?.x) ? Math.round(transform!.x! * (transform?.positionUnit === "px" ? 1 : canvas.width / 100)) : 0,
  y: Number.isFinite(transform?.y) ? Math.round(transform!.y! * (transform?.positionUnit === "px" ? 1 : canvas.height / 100)) : 0,
});

export const rotatePoint = (point: { x: number; y: number }, rotation: number) => {
  const radians = rotation % 360 * Math.PI / 180;
  return { x: point.x * Math.cos(radians) - point.y * Math.sin(radians), y: point.x * Math.sin(radians) + point.y * Math.cos(radians) };
};

export const pointInRotatedFrame = (point: { x: number; y: number }, frame: { centerX: number; centerY: number; width: number; height: number; rotation: number }) => {
  const local = rotatePoint({ x: point.x - frame.centerX, y: point.y - frame.centerY }, -frame.rotation);
  return Math.abs(local.x) <= frame.width / 2 && Math.abs(local.y) <= frame.height / 2;
};

export const draggedClipRotation = (startRotation: number, horizontalDelta: number) => Math.round(startRotation + horizontalDelta / 2);

export const clipRotationHandle = (frame: { centerX: number; centerY: number; width: number; height: number; rotation: number }, panel: CanvasPixelSize) => {
  const radians = frame.rotation % 360 * Math.PI / 180;
  const bottom = frame.centerY + (Math.abs(frame.width * Math.sin(radians)) + Math.abs(frame.height * Math.cos(radians))) / 2;
  return {
    x: Math.max(16, Math.min(panel.width - 16, frame.centerX)),
    y: Math.max(16, Math.min(panel.height - 16, bottom + 32)),
    lineTop: bottom,
    lineHeight: Math.max(0, Math.min(panel.height - 28, bottom + 20) - bottom),
  };
};

export const projectPositionToPreview = (position: { x: number; y: number }, canvas: CanvasPixelSize, preview: CanvasPixelSize) => ({
  x: position.x / canvas.width * preview.width,
  y: position.y / canvas.height * preview.height,
});

export const previewDeltaToProject = (delta: { x: number; y: number }, canvas: CanvasPixelSize, preview: CanvasPixelSize, viewScale: number) => ({
  x: preview.width > 0 && viewScale > 0 ? delta.x / (preview.width * viewScale) * canvas.width : 0,
  y: preview.height > 0 && viewScale > 0 ? delta.y / (preview.height * viewScale) * canvas.height : 0,
});

export const scaleClipTransform = (transform: ClipTransform, factor: number): ClipTransform => {
  if (!Number.isFinite(factor)) return transform;
  const appliedFactor = Math.max(Math.max(0.25 / transform.scaleX, 0.25 / transform.scaleY), Math.min(Math.min(4 / transform.scaleX, 4 / transform.scaleY), factor));
  return { ...transform, scaleX: transform.scaleX * appliedFactor, scaleY: transform.scaleY * appliedFactor };
};

export const changeClipScale = (transform: ClipTransform, axis: "scaleX" | "scaleY", value: number): ClipTransform => {
  if (!Number.isFinite(value)) return transform;
  const scale = clampScale(value);
  return transform.linked ? scaleClipTransform(transform, scale / transform[axis]) : { ...transform, [axis]: scale };
};
