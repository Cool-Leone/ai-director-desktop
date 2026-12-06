import type { LearningReferenceVideo } from './LearningVideoEditor';
import { learningShotRows } from './learningShotRows.ts';
import { durationGroupRanges, validateGroupRanges, type GroupRange, type GroupDurationLimit } from './learningShotGrouping.ts';

export type SpeechDetection = {
  audioPresent: boolean; duration: number; step: number; probabilities: number[];
  speech: { start: number; end: number }[]; detector: string;
};
export type AutomaticAnalysis = { method: 'silero-vad'; detector: string; audioPresent: boolean; note: string };
export type AutomaticProposal = { ranges: GroupRange[]; analysis: AutomaticAnalysis };

export function validateSpeechDetection(value: SpeechDetection): void {
  if (!value || typeof value.audioPresent !== 'boolean' || !Number.isFinite(value.duration) || value.duration < 0
    || !Number.isFinite(value.step) || Math.abs(value.step - .032) > .000001 || typeof value.detector !== 'string'
    || !Array.isArray(value.probabilities) || value.probabilities.some(p => !Number.isFinite(p) || p < 0 || p > 1)
    || !Array.isArray(value.speech) || value.speech.some((s, i) => !s || !Number.isFinite(s.start) || !Number.isFinite(s.end)
      || s.start < 0 || s.end <= s.start || s.end > value.duration + .000001 || (i > 0 && s.start < value.speech[i - 1].end))
    || (value.audioPresent && (!value.probabilities.length || Math.abs(value.probabilities.length * value.step - value.duration) > value.step + .000001))
    || (!value.audioPresent && (value.probabilities.length > 0 || value.speech.length > 0))) throw Error('本地人声检测结果无效，请重试。');
}

// Global optimization over original cuts only.
// Speech is padded by the detector; no text recognition or sentence inference is used.
export function automaticGroupRanges(video: LearningReferenceVideo, detection: SpeechDetection, maxDuration: GroupDurationLimit = 15): AutomaticProposal {
  validateSpeechDetection(detection);
  const fallback = durationGroupRanges(video, maxDuration);
  if (!fallback.length) throw Error('请先生成原分镜。');
  if (!detection.audioPresent) return {
    ranges: fallback.map(range => ({ ...range, reason: '无音轨，按原分镜边界和时长划分' })),
    analysis: { method: 'silero-vad', detector: detection.detector, audioPresent: false, note: `未发现音轨，已按原分镜边界和 4–${maxDuration} 秒时长规则划分。` },
  };
  const rows = learningShotRows(video), last = rows[rows.length - 1].end;
  const probability = (time: number) => {
    let p = 0;
    for (let i = Math.max(0, Math.floor((time - .096) / detection.step)); i <= Math.min(detection.probabilities.length - 1, Math.ceil((time + .096) / detection.step)); i++) p = Math.max(p, detection.probabilities[i]);
    return p;
  };
  const speech = detection.speech;
  const inSpeech = (time: number) => {
    let lo = 0, hi = speech.length;
    while (lo < hi) { const mid = (lo + hi) >>> 1; if (speech[mid].end <= time) lo = mid + 1; else hi = mid; }
    return lo < speech.length && speech[lo].start < time && speech[lo].end > time;
  };
  const cuts = [rows[0].start, ...rows.map(row => row.end)];
  const penalties = cuts.map(time => {
    if (time === last) return 0;
    const p = probability(time);
    return inSpeech(time) || p >= .35 ? 500 + p * 50 : 0;
  });
  const costs = new Array(cuts.length).fill(Infinity), next = new Array<number>(cuts.length);
  costs[cuts.length - 1] = 0;
  for (let i = cuts.length - 2; i >= 0; i--) for (let j = i + 1; j < cuts.length; j++) {
    const length = cuts[j] - cuts[i];
    if (length > maxDuration + .000004) break;
    const cost = costs[j] + 12 + penalties[j] + (length < 4 - .000004 ? 2000 + (4 - length) * 100 : 0) + .002 * (maxDuration - length) ** 2;
    if (cost <= costs[i]) { costs[i] = cost; next[i] = j; }
  }
  const ranges: GroupRange[] = [];
  for (let i = 0; i < cuts.length - 1;) {
    const j = next[i];
    if (!j) throw Error(`无法在 ${maxDuration} 秒内划分，请检查原分镜。`);
    const time = cuts[j];
    const reason = !speech.length ? '未检测到明显人声，按原分镜边界和时长划分' : j === cuts.length - 1 ? '覆盖至原片结束' : inSpeech(time) || probability(time) >= .35
      ? '可能截断连续人声，请试听'
      : '原分镜边界处人声停顿';
    ranges.push({ start: cuts[i], end: time, reason }); i = j;
  }
  validateGroupRanges(video, ranges, maxDuration);
  return { ranges, analysis: { method: 'silero-vad', detector: detection.detector, audioPresent: true,
    note: speech.length ? '已结合本地人声停顿与原分镜边界划分。停顿不等于句末，请试听确认。' : '未检测到明显人声，已结合原分镜边界和时长划分。' } };
}
