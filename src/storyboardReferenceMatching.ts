type NamedVisualAsset = { name: string; nickname?: string; category: string };

const normalized = (value: string) => value.trim().normalize("NFKC").toLocaleLowerCase();

function containsName(prompt: string, name: string): boolean {
  if ([...name].length < 2) return false;
  if (/^[a-z0-9 ]+$/.test(name)) {
    return new RegExp(`(^|[^a-z0-9])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![a-z0-9])`).test(prompt);
  }
  // A numbered group must not match the tail of a different count, e.g.
  // “三名村民” inside “十三名村民”. Keep its location and identity intact.
  const numbered = /^[零〇一二两三四五六七八九十百千万\d]+(?:名|位|个|只)/.test(name);
  let start = prompt.indexOf(name);
  while (start !== -1) {
    if (!numbered || start === 0 || !/[零〇一二两三四五六七八九十百千万\d]/.test(prompt[start - 1])) return true;
    start = prompt.indexOf(name, start + name.length);
  }
  return false;
}

export function storyboardMentionsAsset(prompt: string, asset: NamedVisualAsset): boolean {
  if (asset.category === "audio") return false;
  const body = normalized(prompt);
  return [asset.name, asset.nickname].some(value => {
    if (!value) return false;
    const name = normalized(value);
    if (containsName(body, name)) return true;
    // These suffixes describe the reference image, not the group's identity.
    // Only character assets get this alias; no fuzzy matching of place/count.
    const identity = asset.category === "character" ? name.replace(/(?:群像图|群像)$/, "").trim() : name;
    return identity !== name && containsName(body, identity);
  });
}
