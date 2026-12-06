export const MAX_REFERENCE_IMAGE_BYTES = 3_000_000;
export const MAX_IMAGE_PIXELS = 8_294_400;

function dataUrlByteSize(dataUrl: string): number {
  const encoded = dataUrl.slice(dataUrl.indexOf(",") + 1);
  return Math.floor(encoded.replace(/\s/g, "").length * 3 / 4) - (encoded.endsWith("==") ? 2 : encoded.endsWith("=") ? 1 : 0);
}

/** Compresses only the request copy. The source asset and its stored original are untouched. */
export async function compressReferenceImage(dataUrl: string, maxBytes = MAX_REFERENCE_IMAGE_BYTES): Promise<string> {
  if (!dataUrl.startsWith("data:image/")) return dataUrl;
  if (typeof Image === "undefined" || typeof document === "undefined") throw new Error("当前环境无法压缩参考图片。");
  const image = await new Promise<HTMLImageElement>((resolve, reject) => {
    const value = new Image();
    value.onload = () => resolve(value);
    value.onerror = () => reject(new Error("无法解码超大参考图片。"));
    value.src = dataUrl;
  });
  const pixelsCount = image.naturalWidth * image.naturalHeight;
  if (dataUrlByteSize(dataUrl) <= maxBytes && pixelsCount <= MAX_IMAGE_PIXELS) return dataUrl;
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  if (!context || !image.naturalWidth || !image.naturalHeight) throw new Error("无法读取参考图片尺寸。");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  context.drawImage(image, 0, 0);
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
  let transparent = false;
  for (let index = 3; index < pixels.length; index += 4) {
    if (pixels[index] < 255) { transparent = true; break; }
  }
  let scale = Math.min(1, Math.sqrt(MAX_IMAGE_PIXELS / pixelsCount));
  for (let pass = 0; pass < 12; pass += 1) {
    canvas.width = Math.max(1, Math.floor(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.floor(image.naturalHeight * scale));
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    for (const quality of transparent ? [1] : [0.95, 0.90, 0.85, 0.80, 0.75, 0.70, 0.60, 0.50]) {
      const result = canvas.toDataURL(transparent ? "image/png" : "image/jpeg", quality);
      if (dataUrlByteSize(result) <= maxBytes) return result;
    }
    scale *= 0.82;
  }
  throw new Error("参考图片压缩后仍超过 3MB，请降低原图分辨率后重试。");
}

export async function compressReferenceImages<T extends { dataUrl: string }>(images: readonly T[]): Promise<T[]> {
  return Promise.all(images.map(async image => ({ ...image, dataUrl: await compressReferenceImage(image.dataUrl) })));
}
