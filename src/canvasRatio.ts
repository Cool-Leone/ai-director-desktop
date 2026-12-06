export const canvasRatioOptions = ["21:9", "16:9", "9:16", "1:1", "4:3"] as const;

export type CanvasRatio = typeof canvasRatioOptions[number];

export const canvasResolution = (ratio: CanvasRatio, shortSide: number) => {
  const [w, h] = ratio.split(":").map(Number);
  const scale = shortSide / Math.min(w, h);
  return { width: Math.round(w * scale / 2) * 2, height: Math.round(h * scale / 2) * 2 };
};

export const mediaFitSize = (canvas: { width: number; height: number }, aspect: number, fit: "cover" | "contain" = "cover") => {
  const width = Math.max(0, (fit === "cover" ? Math.max : Math.min)(canvas.width, canvas.height * aspect));
  return { width, height: width / aspect };
};

export const fitCanvasRatioWithin = (maxWidth: number, maxHeight: number, ratio: CanvasRatio) => {
  const [ratioWidth, ratioHeight] = ratio.split(":").map(Number);
  const scale = Math.min(maxWidth / ratioWidth, maxHeight / ratioHeight);
  const even = (size: number, limit: number) => Math.max(2, Math.min(Math.floor(limit / 2) * 2, Math.round(size / 2) * 2));
  return { width: even(ratioWidth * scale, maxWidth), height: even(ratioHeight * scale, maxHeight) };
};

export const nearestCanvasRatio = (width: number, height: number): CanvasRatio | null => {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  const aspect = width / height;
  const ratio = (value: CanvasRatio) => {
    const [w, h] = value.split(":").map(Number);
    return w / h;
  };
  return canvasRatioOptions.reduce((nearest, candidate) =>
    Math.abs(ratio(candidate) - aspect) < Math.abs(ratio(nearest) - aspect) ? candidate : nearest);
};
