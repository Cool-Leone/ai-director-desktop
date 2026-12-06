type Asset = { editorGenerated?: boolean; source?: string };

// Originals also carry edit history. Only saved outputs belong in the Edit category.
// Source labels recognize results saved before the explicit marker was introduced.
export function isEditorGeneratedAsset(asset: Asset): boolean {
  return asset.editorGenerated === true || /^(?:图片编辑|素材编辑|视频截图|AI 图片处理(?: · .+)?)$/.test(asset.source ?? "");
}

// 编辑结果不再是独立主分类：按主体素材归入角色/场景/道具，其余归入其他。
export const editorAssetCategories = [["character", "角色"], ["scene", "场景"], ["prop", "道具"], ["audio", "音频"], ["other", "其他"]] as const;

export function isEditableLibraryAsset(asset: { kind?: string; category?: string }): boolean {
  if (asset.category === "other") return true;
  if (asset.category === "audio") return asset.kind === "audio";
  return (!asset.kind || asset.kind === "image") && ["character", "scene", "prop"].includes(asset.category ?? "");
}
