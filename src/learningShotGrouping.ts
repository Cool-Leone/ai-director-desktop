import type { LearningReferenceVideo } from './LearningVideoEditor';
import { learningShotRows, type LearningShotRow } from './learningShotRows.ts';
import type { AutomaticAnalysis } from './learningAutomaticGrouping';
import { learningFrameRate, learningVideoDurationTimecode, learningVideoFrame, learningVideoTimecode } from './learningVideoTimecode.ts';

export type ShotGroupingMode = 'single' | 'duration';
export type GroupRange = { start: number; end: number; reason?: string };
export type GroupDurationLimit = 10 | 15 | 30;
export type ShotGrouping = { mode: ShotGroupingMode; sourceSignature: string; sourcePromptSignature?: string; ranges: GroupRange[]; prompts: Record<string, string>; raw?: string; analysis?: AutomaticAnalysis; maxDuration?: GroupDurationLimit };
export const groupingLabels = { single: '逐分镜', duration: '自动合并' };
const epsilon = 0.000004;
export function groupRangeKey(start: number, end: number, frameRate = 24) {
  const rate = learningFrameRate(frameRate);
  return `group:${rate}:${learningVideoFrame(start, rate)}-${learningVideoFrame(end, rate)}`;
}
export function shotSourceSignature(video?: LearningReferenceVideo) {
  return JSON.stringify(learningShotRows(video).map(row => [row.key, row.start, row.end]));
}
export function validateGroupRanges(video: LearningReferenceVideo, ranges: GroupRange[], maxDuration: GroupDurationLimit = 15): void {
  const originals = learningShotRows(video);
  if (!originals.length || !ranges.length || ranges.length > 240) throw Error('分组需包含 1–240 个镜号。');
  if (originals.some((row, i) => !Number.isFinite(row.start) || !Number.isFinite(row.end) || row.start < 0 || row.end <= row.start || (i > 0 && Math.abs(row.start - originals[i - 1].end) > epsilon))) throw Error('原分镜范围不连续或无效，请先到主题检查分镜。');
  for (let i = 0; i < ranges.length; i++) {
    const range = ranges[i];
    if (!Number.isFinite(range.start) || !Number.isFinite(range.end) || range.end <= range.start || range.end - range.start > maxDuration + epsilon) throw Error(`每组时长必须大于 0 且不超过 ${maxDuration} 秒。`);
    if (learningVideoFrame(range.end, video.frameRate) <= learningVideoFrame(range.start, video.frameRate)) throw Error('分组边界落在同一帧，请调整分组。');
    if (!originals.some(row => range.start === row.start) || !originals.some(row => range.end === row.end)) throw Error('分组边界必须与原分镜边界一致，请重新划分。');
    const expected = i ? ranges[i - 1].end : originals[0].start;
    if (Math.abs(range.start - expected) > epsilon) throw Error('分组时间存在遗漏、重叠或顺序错误。');
  }
  if (Math.abs(ranges[ranges.length - 1].end - originals[originals.length - 1].end) > epsilon) throw Error('分组未覆盖全部原分镜。');
}
export function activeShotGrouping(video?: LearningReferenceVideo): ShotGrouping | undefined {
  const grouping = video?.generationGrouping;
  if (!video || !grouping || grouping.mode === 'single' || grouping.sourceSignature !== shotSourceSignature(video)) return undefined;
  try { validateGroupRanges(video, grouping.ranges, grouping.mode === 'duration' ? grouping.maxDuration ?? 15 : 15); return grouping; } catch { return undefined; }
}
export function learningGenerationRows(video?: LearningReferenceVideo): LearningShotRow[] {
  const originals = learningShotRows(video), grouping = activeShotGrouping(video);
  if (!video || !grouping) return originals;
  return grouping.ranges.map((range, index) => ({
    key: groupRangeKey(range.start, range.end, video.frameRate), number: String(index + 1).padStart(2, '0'), start: range.start, end: range.end, frameRate: video.frameRate,
    sources: originals.filter(row => row.start < range.end - epsilon && row.end > range.start + epsilon),
    reason: range.reason,
  }));
}
export function generationPromptMap(video: LearningReferenceVideo | undefined, originals: Record<string, string>) {
  return activeShotGrouping(video)?.prompts ?? originals;
}
export function groupDurationText(seconds: number) { return String(Number(seconds.toFixed(3))); }

// Minimize short tails first, then the number of groups. All normal cuts stay at original boundaries.
export function durationGroupRanges(video: LearningReferenceVideo, maxDuration: GroupDurationLimit = 15): GroupRange[] {
  const originals = learningShotRows(video);
  if (!originals.length) return [];
  if (originals.some((row, index) => !Number.isFinite(row.start) || !Number.isFinite(row.end) || row.end <= row.start || row.start < 0 || (index && Math.abs(row.start - originals[index - 1].end) > epsilon))) throw Error('原分镜范围不连续或无效，请先到主题检查分镜。');
  const oversized = originals.find(row => row.end - row.start > maxDuration + epsilon);
  if (oversized) throw Error(`原分镜 ${oversized.number} 超过 ${maxDuration} 秒，请先手动拆分该分镜或提高时长上限。`);
  const atoms = originals;
  const costs = new Array(atoms.length + 1).fill(Infinity), next = new Array(atoms.length);
  costs[atoms.length] = 0;
  for (let i = atoms.length - 1; i >= 0; i--) {
    for (let j = i; j < atoms.length; j++) {
      const duration = atoms[j].end - atoms[i].start;
      if (duration > maxDuration + epsilon) break;
      const cost = costs[j + 1] + 1 + (duration < 4 - epsilon ? 1000 + (4 - duration) : 0);
      if (cost <= costs[i]) { costs[i] = cost; next[i] = j + 1; }
    }
  }
  const ranges: GroupRange[] = [];
  for (let i = 0; i < atoms.length;) {
    const end = next[i];
    if (!end) throw Error(`无法按 ${maxDuration} 秒上限划分，请检查原分镜。`);
    ranges.push({ start: atoms[i].start, end: atoms[end - 1].end, reason: '按原分镜边界合并' });
    i = end;
  }
  validateGroupRanges(video, ranges, maxDuration);
  return ranges;
}
export function groupedSourcePrompt(row: LearningShotRow, prompts: Record<string, string>): string {
  if (!row.sources?.some(source => prompts[source.key]?.trim())) return '';
  const parts = row.sources.map(source => {
    const start = Math.max(source.start, row.start), end = Math.min(source.end, row.end);
    const partial = start > source.start + epsilon || end < source.end - epsilon;
    return `${groupDurationText(start - row.start)}–${groupDurationText(end - row.start)}s｜原分镜 ${source.number}${partial ? '（仅使用该时间区间内的内容）' : ''}\n${prompts[source.key]?.trim() || '（此原分镜尚无提示词）'}`;
  });
  return `${groupPromptHeading(row)}\n按以下时间顺序切换镜头，保持人物、动作和对白衔接：\n\n${parts.join('\n\n')}`;
}
export function groupPromptHeading(row: LearningShotRow) {
  return `镜头 ${row.number}｜总时长${Math.max(4, Math.ceil(row.end - row.start - epsilon))}s｜原片 ${learningVideoTimecode(row.start, row.frameRate)}–${learningVideoTimecode(row.end, row.frameRate)}｜片段时长${learningVideoDurationTimecode(row.start, row.end, row.frameRate)}`;
}
export function buildShotGrouping(video: LearningReferenceVideo, mode: ShotGroupingMode, ranges: GroupRange[], originals: Record<string, string>, maxDuration: GroupDurationLimit = 15): ShotGrouping {
  if (mode !== 'single') validateGroupRanges(video, ranges, mode === 'duration' ? maxDuration : 15);
  const sourceSignature = shotSourceSignature(video);
  const sourcePromptSignature = JSON.stringify(learningShotRows(video).map(row => [row.key, originals[row.key] ?? '']));
  const existing = video.generationGrouping;
  const reuse = existing?.sourceSignature === sourceSignature && existing?.sourcePromptSignature === sourcePromptSignature;
  const grouping: ShotGrouping = { mode, ranges: mode === 'single' ? [] : ranges, sourceSignature, sourcePromptSignature, prompts: { ...(reuse ? existing.prompts : {}) }, ...(mode === 'duration' ? { maxDuration } : {}) };
  const nextVideo = { ...video, generationGrouping: grouping };
  if (mode !== 'single') for (const row of learningGenerationRows(nextVideo)) {
    grouping.prompts[row.key] ??= groupedSourcePrompt(row, originals);
  }
  return grouping;
}

