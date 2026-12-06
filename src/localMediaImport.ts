type ImportSource = { source: string; localPath?: string; originalPath?: string; libraryCategory?: "import" | "other" };

/** 从本地文件选择器加入的素材（不含聊天参考图、拉片参考视频等引用）。 */
export function isLocalFileImport(asset: ImportSource): boolean {
  return asset.source === "本地导入"
    || (asset.source === "音频资产" && /[/\\]assets[/\\]local-imports[/\\]/i.test(asset.originalPath ?? asset.localPath ?? ""));
}

export function isLocalImportedAsset(asset: ImportSource): boolean {
  return isLocalFileImport(asset) || ["导入参考图", "参考视频导入"].includes(asset.source);
}

/**
 * 「导入」分类的判定：只有剪辑页导入时写入的 libraryCategory: "import" 才算。
 * 历史无标记的本地导入、聊天参考图、拉片参考视频、封面和截图统一留在「其他」，
 * 避免来源不明的素材混进「导入」；如确属剪辑导入，可在「其他」详情里手动改回。
 */
export function isImportLibraryAsset(asset: ImportSource): boolean {
  return asset.libraryCategory === "import";
}

export const localMediaExtensions = ["png", "jpg", "jpeg", "webp", "mp4", "mov", "webm", "m4v", "mp3", "wav", "m4a", "ogg", "aac", "flac"];

export function readLocalMediaFile(file: File): Promise<{ name: string; dataUrl: string }> {
  if (!localMediaExtensions.includes(file.name.split(".").pop()?.toLowerCase() ?? "")) {
    return Promise.reject(new Error(`不支持导入“${file.name}”，请选择图片、视频或音频文件。`));
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => typeof reader.result === "string" ? resolve({ name: file.name, dataUrl: reader.result }) : reject(new Error(`无法读取“${file.name}”。`));
    reader.onerror = () => reject(reader.error ?? new Error(`无法读取“${file.name}”。`));
    reader.readAsDataURL(file);
  });
}
