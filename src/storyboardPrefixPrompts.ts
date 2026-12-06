export type StoryboardPrefixSettings = {
  storyboardSharedPrefixPrompt?: string;
  storyboardImagePrefixPrompt?: string;
  storyboardPositionPrefixPrompt?: string;
  storyboardVideoPrefixPrompt?: string;
};

export function storyboardGenerationPrefix(settings: StoryboardPrefixSettings | undefined, kind: "image" | "video" | "position-video"): string {
  if (kind === "video") return settings?.storyboardVideoPrefixPrompt?.trim() ?? "";
  const specific = kind === "image" ? settings?.storyboardImagePrefixPrompt : settings?.storyboardPositionPrefixPrompt;
  return [settings?.storyboardSharedPrefixPrompt?.trim(), specific?.trim()].filter(Boolean).join("\n\n");
}
