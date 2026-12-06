export type EditPropertyAssetKind = "video" | "image" | "audio" | "text";
export type EditPropertyPanel = "video" | "audio" | "text";

export const editPropertyPanel = (kinds: readonly EditPropertyAssetKind[]): EditPropertyPanel | "mixed" | null => {
  const panels = new Set<EditPropertyPanel>(kinds.map((kind) => kind === "image" ? "video" : kind));
  if (panels.size === 0) return null;
  if (panels.size > 1) return "mixed";
  return panels.values().next().value ?? null;
};
