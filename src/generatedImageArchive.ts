type NamedImage = { id: string; kind: string; name: string };

export function imageNameAllocator(names: string[]) {
  const used = new Set(names.map(name => name.trim()));
  let largest = 0;
  for (const name of used) {
    const match = name.match(/^AI 图片 (\d+)$/);
    if (match && Number.isSafeInteger(Number(match[1]))) largest = Math.max(largest, Number(match[1]));
  }
  return () => {
    let name: string;
    do { if (largest >= Number.MAX_SAFE_INTEGER) largest = 0; name = `AI 图片 ${++largest}`; } while (used.has(name));
    used.add(name);
    return name;
  };
}

// Repair automatic names only. A user's explicit rename remains theirs.
export function uniqueGeneratedImageNames<T extends NamedImage>(assets: T[], renamed: Record<string, string> = {}): T[] {
  const allocate = imageNameAllocator([...assets.map(asset => asset.name), ...Object.values(renamed)]);
  const used = new Set(Object.values(renamed).map(name => name.trim()));
  return assets.map(asset => {
    if (asset.kind !== 'image' || renamed[asset.id]?.trim() || !/^AI 图片 \d+$/.test(asset.name)) return asset;
    const name = used.has(asset.name) ? allocate() : asset.name;
    used.add(name);
    return name === asset.name ? asset : { ...asset, name };
  });
}

export function referenceImageLocation(path: string, dataUrl?: string) {
  // Chat attachment paths may also be synthetic library IDs or remote URLs.
  const originalPath = /^(?:[A-Za-z]:[\\/]|\/|\\\\)/.test(path) ? path : undefined;
  if (!originalPath && !dataUrl) return null;
  return { url: dataUrl ?? originalPath!, ...(originalPath ? { originalPath } : {}) };
}

export function imagePreviewDescription(asset: { originUrl?: string; url: string }) {
  return /^https?:/.test(asset.originUrl ?? asset.url) ? '仅可在线预览' : '仅保留图片数据预览';
}

export function isUnarchivedImage(asset: { kind: string; originalPath?: string; localPath?: string; originUrl?: string; url: string }) {
  return asset.kind === 'image' && !asset.originalPath && !asset.localPath && /^(https?:|data:image\/)/.test(asset.originUrl ?? asset.url);
}

const MAX_IMAGE_BYTES = 30 * 1024 * 1024;

// WebView uses the same network route as the visible image (including its proxy).
export async function downloadImageInBrowser(url: string): Promise<string> {
  if (url.startsWith('data:image/')) return url;
  const parsed = new URL(url);
  if (!['https:', 'http:'].includes(parsed.protocol)) throw new Error('图片下载地址无效。');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  try {
    const response = await fetch(url, { credentials: 'omit', signal: controller.signal });
    if (!response.ok) throw new Error(`图片下载返回 HTTP ${response.status}。`);
    if (Number(response.headers.get('content-length')) > MAX_IMAGE_BYTES) throw new Error('图片超过 30MB。');
    const reader = response.body?.getReader();
    if (!reader) throw new Error('无法读取图片内容。');
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > MAX_IMAGE_BYTES) { await reader.cancel(); throw new Error('图片超过 30MB。'); }
      chunks.push(value);
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    const mime = bytes[0] === 137 && bytes[1] === 80 && bytes[2] === 78 && bytes[3] === 71 ? 'image/png'
      : bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 ? 'image/jpeg'
      : String.fromCharCode(...bytes.subarray(0, 4)) === 'RIFF' && String.fromCharCode(...bytes.subarray(8, 12)) === 'WEBP' ? 'image/webp' : '';
    if (!mime) throw new Error('下载结果不是 PNG、JPG 或 WEBP 图片。');
    let binary = '';
    for (let index = 0; index < bytes.length; index += 8192) binary += String.fromCharCode(...bytes.subarray(index, index + 8192));
    return `data:${mime};base64,${btoa(binary)}`;
  } finally { clearTimeout(timer); }
}

export async function cacheImageWithBrowser<T>(url: string, save: (source: string) => Promise<T>, download = downloadImageInBrowser): Promise<T> {
  let source: string;
  try { source = await download(url); }
  catch (browserError) {
    try { return await save(url); }
    catch (nativeError) { throw new Error(`浏览器下载：${String(browserError)}；本地下载：${String(nativeError)}`); }
  }
  // Local storage errors must not trigger a second network download.
  return save(source);
}

export async function cacheImageBatch<T>(urls: string[], cache: (url: string) => Promise<T>) {
  const successes: Array<{ image: T; originUrl: string }> = [];
  const errors: Record<string, string> = {};
  for (const originUrl of new Set(urls)) {
    try { successes.push({ image: await cache(originUrl), originUrl }); }
    catch (error) { errors[originUrl] = String(error); }
  }
  return { successes, errors };
}
