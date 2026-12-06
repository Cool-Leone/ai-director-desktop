export type StoryboardShot = {
  id: string;
  prompt: string;
  // Only the rewritten 新分镜 is stored; 原分镜 lives in prompt.
  promptVariants?: Partial<Record<"modified", string>>;
  shotNumber?: string;
  parentShotId?: string;
  nextSupplementIndex?: number;
  referenceAssetIds?: string[];
  imageAssetId?: string;
  imageAssetIds?: string[];
  poseReferenceAssetIds?: string[]; // Selected storyboard images and captured frames, in selection order.
  positionReferenceAssetIds?: string[]; // All captured frames belonging to this shot, including unselected frames.
  continuePreviousImage?: boolean;
  useSourceVideoReference?: boolean;
  videoAssetId?: string;
  videoAssetIds?: string[];
  positionVideoAssetId?: string;
  positionVideoAssetIds?: string[];
};

// Legacy projects have no stored numbers. Count only original shots for them.
export function storyboardShotNumbers(shots: readonly StoryboardShot[]): string[] {
  let original = 0;
  return shots.map(shot => {
    if (!shot.parentShotId) original += 1;
    return shot.shotNumber ?? String(original).padStart(2, "0");
  });
}

function supplementSuffix(index: number): string {
  let suffix = "";
  for (let value = index + 1; value > 0; value = Math.floor((value - 1) / 26)) {
    suffix = String.fromCharCode(97 + (value - 1) % 26) + suffix;
  }
  return suffix;
}

function suffixIndex(suffix: string): number {
  let value = 0;
  for (const letter of suffix) value = value * 26 + letter.charCodeAt(0) - 96;
  return value - 1;
}

export function insertStoryboardSupplement(shots: readonly StoryboardShot[], sourceId: string, newId: string): StoryboardShot[] {
  const source = shots.find(shot => shot.id === sourceId);
  if (!source || shots.some(shot => shot.id === newId)) return [...shots];
  const rootId = source.parentShotId ?? source.id;
  const rootIndex = shots.findIndex(shot => shot.id === rootId && !shot.parentShotId);
  if (rootIndex < 0) return [...shots];
  const numbers = storyboardShotNumbers(shots);
  const next = shots.map((shot, index) => ({ ...shot, shotNumber: numbers[index] }));
  const root = next[rootIndex];
  // Persist the counter on the original shot so deleted suffixes stay reserved.
  let suffix = root.nextSupplementIndex ?? 0;
  for (const shot of next.filter(shot => shot.parentShotId === rootId)) {
    const letters = shot.shotNumber.slice(root.shotNumber.length);
    if (/^[a-z]+$/.test(letters)) suffix = Math.max(suffix, suffixIndex(letters) + 1);
  }
  root.nextSupplementIndex = suffix + 1;
  let insertionIndex = rootIndex + 1;
  while (insertionIndex < next.length && next[insertionIndex].parentShotId === rootId) insertionIndex += 1;
  const supplement: StoryboardShot & { shotNumber: string } = {
    id: newId, parentShotId: rootId, shotNumber: `${root.shotNumber}${supplementSuffix(suffix)}`,
    prompt: "", referenceAssetIds: [...(source.referenceAssetIds ?? [])],
  };
  next.splice(insertionIndex, 0, supplement);
  return next;
}

export function removeStoryboardSupplement(shots: readonly StoryboardShot[], shotId: string): StoryboardShot[] {
  return shots.filter(shot => shot.id !== shotId || !shot.parentShotId);
}
