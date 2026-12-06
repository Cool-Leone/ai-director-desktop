// Replace the generated mapping header before preparing a new request.
const legacyReferenceBlock = /(^|\n)参考图对应关系：\n(?:图\d+：[^\n]*\n)+请按上述对应关系使用参考图，角色外观参考对应图片，动作与剧情遵循下方分镜提示词。\n\n/g;
const generatedReferenceBlock = /(^|\n)(?:图(?:片)?\d+是[^\n]*\n)+\n/g;

export function cleanGeneratedReferenceBlocks(prompt: string): string {
  const imageReferenceBlock = /(^|\n)参考图片对应关系（按上传顺序）：\n(?:图片\d+：[^\n]*\n)+请使用对应参考图保持人物外观、场景和道具一致，画面内容遵循下方分镜提示词。\n\n/g;
  return prompt.replace(legacyReferenceBlock, "$1").replace(imageReferenceBlock, "$1").replace(generatedReferenceBlock, "$1");
}

function normalizedReferenceName(name: string): string {
  return name.replace(/\s+/g, " ").trim() || "参考图片";
}

function referenceSubject(name: string): string {
  return normalizedReferenceName(name)
    .replace(/^(?:角色|场景|道具)\s*[·:/|>-]\s*/u, "")
    .replace(/\.(?:png|jpe?g|webp)$/iu, "")
    .trim();
}

function promptNamesReference(prompt: string, name: string): boolean {
  const subject = referenceSubject(name);
  return subject !== "参考图片" && subject.length > 0 && prompt.includes(subject);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function annotateReferenceSubjects(prompt: string, names: readonly string[]): string {
  const subjects = names
    .map((name, index) => ({ subject: referenceSubject(name), number: index + 1 }))
    .filter(item => item.subject.length > 0 && item.subject !== "参考图片")
    .sort((left, right) => right.subject.length - left.subject.length);
  if (!subjects.length) return prompt;
  // Identical names cannot identify one image unambiguously; leave them alone.
  const uniqueSubjects = subjects.filter(item => subjects.filter(other => other.subject === item.subject).length === 1);
  if (!uniqueSubjects.length) return prompt;
  const numbers = new Map(uniqueSubjects.map(item => [item.subject, item.number]));
  const pattern = new RegExp(`(${uniqueSubjects.map(item => escapeRegExp(item.subject)).join("|")})(@图(?:片)?[0-9一二三四五六七八九十百]+)?`, "g");
  const annotateText = (text: string): string => text.replace(pattern, (_match, subject: string, marker: string | undefined) =>
    `${subject}${marker ? marker.replace(/^@图(?!片)/, "@图片") : `@图片${numbers.get(subject)}`}`);

  // Keep quoted dialogue intact; reference markers belong to visual/action text.
  return prompt.split(/("[^"\n]*"|“[^”]*”|「[^」]*」|『[^』]*』)/u).map((part, index) => index % 2 ? part : annotateText(part)).join("");
}

export function videoReferencePrompt(prompt: string, referenceNames: readonly string[], poseReferenceCount = 0, prefix = ""): string {
  if (prefix.trim()) return `${prefix.trim()}\n\n${videoReferencePrompt(prompt, referenceNames, poseReferenceCount)}`;
  const original = cleanGeneratedReferenceBlocks(prompt);
  if (!referenceNames.length) return original;

  const names = referenceNames.map(normalizedReferenceName);
  // A lone, unnamed reference adds no useful information. Keep a mapping for
  // a named subject so the model can distinguish the image from the prompt.
  const poseCount = Math.max(0, Math.min(names.length, poseReferenceCount));
  const materialCount = names.length - poseCount;
  const shouldMap = poseCount > 0 || names.length > 1 || promptNamesReference(original, names[0]);
  if (!shouldMap) return original;

  const mapping = names.map((name, index) => `图片${index + 1}是${index >= materialCount ? "按剧情发展的人物站位和姿势参考图，请结合剧情顺序参考其中的人物位置、相互关系和动作姿态。" : name}`).join("\n");
  const annotated = annotateReferenceSubjects(original, names.slice(0, materialCount));
  return `${mapping}\n\n${annotated}`;
}
