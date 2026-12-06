// Explicit totals may appear outside the heading. Time ranges are read only
// from the heading so internal camera cuts cannot become the row duration.
export function storyboardPromptSeconds(prompt: string): number | undefined {
  const normalized = prompt.normalize("NFKC");
  const lines = normalized.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const heading = lines.find((line) => /^#{0,6}\s*[【\[]?(?:段落|镜号|分镜)\s*\d/.test(line)) ?? lines[0] ?? "";
  const totalPattern = /总时长\s*[:：]?\s*(\d+(?:\.\d+)?)\s*(?:s|秒)/i;
  const headingTotal = heading.match(totalPattern);
  // A malformed heading total must not be hidden by a different body value.
  if (/总时长/.test(heading) && !headingTotal) throw new Error("无法识别本镜总时长，请检查总时长或手动指定时长。");
  if (!headingTotal && lines.some((line) => /总时长\s*[:：]?\s*(?:几|多少|未知)/.test(line))) {
    throw new Error("无法识别本镜总时长，请检查总时长或手动指定时长。");
  }
  const total = headingTotal ?? normalized.match(totalPattern);
  if (total) return Number(total[1]);
  const range = heading.match(/(\d+(?:\.\d+)?)\s*(?:s|秒)?\s*[-–—~～至]\s*(\d+(?:\.\d+)?)\s*(?:s|秒)/i);
  return range ? Number(range[2]) - Number(range[1]) : undefined;
}

// The video provider decides the ceiling: prompts may plan up to 30 seconds and
// each generation path clamps to its own accepted maximum.
export const storyboardPromptMaximumSeconds = 30;

export function storyboardVideoSeconds(prompt: string, manualDuration = "", minimum = 4, maximum = storyboardPromptMaximumSeconds): string {
  let seconds: number;
  if (manualDuration.trim()) {
    seconds = Number(manualDuration);
  } else {
    const parsed = storyboardPromptSeconds(prompt);
    if (parsed === undefined) throw new Error("无法读取本镜时长，请填写总时长或标题起止时间，也可手动指定时长。");
    seconds = parsed;
  }
  if (!Number.isInteger(seconds) || seconds < minimum || seconds > maximum) {
    // 新分镜可以写到 30 秒；当前供应商更短时，说明限制来自视频侧而不是提示词。
    throw new Error(maximum < storyboardPromptMaximumSeconds
      ? `本镜时长 ${seconds} 秒超出当前视频服务的 ${maximum} 秒上限，请缩短新分镜总时长或切换视频服务。`
      : `本镜时长 ${seconds} 秒不受支持，请调整为 ${minimum}–${maximum} 秒的整数，或手动指定时长。`);
  }
  return String(seconds);
}
