import type { StoryboardShot } from "./storyboardShots.ts";

type ReferenceImage = {
  id: string;
  kind: string;
  url: string;
  originalPath?: string;
  localPath?: string;
  thumbnailPath?: string;
};

// Older projects placed captured frames in the material list. Move only those
// selections, preserving their order and leaving unselected captures untouched.
export function migrateStoryboardPoseReferences<T extends StoryboardShot>(shot: T): T {
  const positionIds = new Set(shot.positionReferenceAssetIds ?? []);
  const legacyIds = (shot.referenceAssetIds ?? []).filter(id => positionIds.has(id));
  if (!legacyIds.length) return shot;
  return { ...shot,
    referenceAssetIds: shot.referenceAssetIds?.filter(id => !positionIds.has(id)),
    poseReferenceAssetIds: [...new Set([...(shot.poseReferenceAssetIds ?? []), ...legacyIds])],
  };
}

export function moveStoryboardPoseReference<T extends StoryboardShot>(shot: T, fromId: string, toId: string): T {
  const migrated = migrateStoryboardPoseReferences(shot);
  const ids = [...new Set(migrated.poseReferenceAssetIds ?? [])];
  const from = ids.indexOf(fromId);
  const to = ids.indexOf(toId);
  if (from < 0 || to < 0 || from === to) return migrated;
  ids.splice(from, 1);
  ids.splice(to, 0, fromId);
  return { ...migrated, poseReferenceAssetIds: ids };
}

export function storyboardVideoReferences<T extends ReferenceImage>(shot: StoryboardShot, assets: readonly T[], deletedIds: readonly string[] = []) {
  shot = migrateStoryboardPoseReferences(shot);
  const available = new Map(assets.filter(asset => asset.kind === "image" && !deletedIds.includes(asset.id)
    && (asset.originalPath || asset.localPath || asset.thumbnailPath || asset.url.startsWith("data:image/"))).map(asset => [asset.id, asset]));
  const resolve = (ids: readonly string[]) => [...new Set(ids)].flatMap(id => {
    const asset = available.get(id);
    return asset ? [asset] : [];
  });
  const materials = resolve(shot.referenceAssetIds ?? []);
  const shotImageIds = new Set([...(shot.imageAssetIds ?? []), ...(shot.imageAssetId ? [shot.imageAssetId] : []), ...(shot.positionReferenceAssetIds ?? [])]);
  // Keep selection order even when newly generated images appear at the top.
  const materialIds = new Set(materials.map(asset => asset.id));
  const poses = resolve((shot.poseReferenceAssetIds ?? []).filter(id => shotImageIds.has(id) && !materialIds.has(id)));
  const referenceIds = new Set([...materials, ...poses].map(asset => asset.id));
  return { materials, poses, references: [...materials, ...poses], missingMaterialCount: [...new Set(shot.referenceAssetIds ?? [])].filter(id => !referenceIds.has(id)).length };
}

export function storyboardVideoRequestReferences<T extends ReferenceImage>(
  references: ReturnType<typeof storyboardVideoReferences<T>>,
  kind: "video" | "position-video",
): T[] {
  return kind === "position-video" ? references.materials : references.references;
}
