export type SubtitleEngine = "local";
export type SubtitleModel = "small" | "medium" | "large-v3";
export type SubtitleSegment = { start: number; end: number; text: string };
export type SubtitleOptions = { engine: SubtitleEngine; model: SubtitleModel; language: string; replace: boolean };
export type SubtitleSource = "faster-whisper" | "doubao-asr";
export type SubtitleTextClip = { id: string; track: number; start: number; duration: number; text: string; fontSize: number; color: string; subtitleSource?: SubtitleSource };

/** 自动生成的字幕来源。替换旧字幕时必须覆盖所有来源，否则换引擎后会叠加两份。 */
export const automaticSubtitleSources: readonly SubtitleSource[] = ["faster-whisper", "doubao-asr"];
export const isAutomaticSubtitle = (clip: { subtitleSource?: SubtitleSource }) =>
  Boolean(clip.subtitleSource && automaticSubtitleSources.includes(clip.subtitleSource));

export const subtitleSourceLabels: Record<SubtitleSource, string> = {
  "faster-whisper": "本地 Whisper",
  "doubao-asr": "历史云端识别（已下线）",
};

/** 长句按字数和时长二次拆行，避免字幕糊满屏幕。 */
const MAX_SUBTITLE_CHARS = 20;
const MAX_SUBTITLE_SECONDS = 6;

function splitText(text: string, parts: number): string[] {
  const chars = Array.from(text.trim());
  if (parts <= 1 || chars.length < parts) return [chars.join("")];
  const size = Math.ceil(chars.length / parts);
  const chunks: string[] = [];
  for (let index = 0; index < chars.length; index += size) chunks.push(chars.slice(index, index + size).join("").trim());
  return chunks.filter(Boolean);
}

/** 优先在标点处断开，断不开再按字数均分；两段都太短时保持原样。 */
export function splitLongSegments(segments: readonly SubtitleSegment[]): SubtitleSegment[] {
  return segments.flatMap(segment => {
    const text = segment.text.trim();
    const duration = segment.end - segment.start;
    if (!text) return [];
    const length = Array.from(text).length;
    if (length <= MAX_SUBTITLE_CHARS && duration <= MAX_SUBTITLE_SECONDS) return [{ ...segment, text }];
    const parts = Math.min(
      4,
      Math.max(1, Math.ceil(length / MAX_SUBTITLE_CHARS), Math.ceil(duration / MAX_SUBTITLE_SECONDS)),
    );
    if (parts <= 1) return [{ ...segment, text }];
    const clauses = text.split(/(?<=[，,。！？!?；;、])/u).map(clause => clause.trim()).filter(Boolean);
    let pieces: string[];
    if (clauses.length >= parts) {
      // 把相邻短句合并到接近均分长度，避免切出「好。」这种单字字幕。
      const target = length / parts;
      pieces = [];
      let buffer = "";
      for (const clause of clauses) {
        const merged = buffer + clause;
        if (buffer && Array.from(merged).length > target && pieces.length < parts - 1) {
          pieces.push(buffer);
          buffer = clause;
        } else {
          buffer = merged;
        }
      }
      if (buffer) pieces.push(buffer);
    } else {
      pieces = splitText(text, parts);
    }
    if (pieces.length <= 1) return [{ ...segment, text }];
    const weights = pieces.map(piece => Math.max(1, Array.from(piece).length));
    const total = weights.reduce((sum, value) => sum + value, 0);
    let cursor = segment.start;
    return pieces.map((piece, index) => {
      const share = duration * (weights[index] / total);
      const start = cursor;
      const end = index === pieces.length - 1 ? segment.end : Math.min(segment.end, cursor + share);
      cursor = end;
      return { start, end, text: piece };
    });
  });
}

export function buildSubtitleClips(
  segments: SubtitleSegment[],
  duration: number,
  fps: number,
  track: number,
  makeId: () => string,
  source: SubtitleSource = "faster-whisper",
  splitLong = true,
): SubtitleTextClip[] {
  const endFrame = Math.round(duration * fps);
  const usable = segments.filter(s => Number.isFinite(s.start) && Number.isFinite(s.end) && s.end > s.start && s.end > 0 && s.start < duration && s.text.trim())
    .sort((a, b) => a.start - b.start);
  const prepared = splitLong ? splitLongSegments(usable) : usable;
  let previousEnd = 0;
  return prepared.flatMap(segment => {
    const start = Math.max(previousEnd, 0, Math.round(segment.start * fps + 1e-7));
    const end = Math.min(endFrame, Math.max(start + 1, Math.round(segment.end * fps + 1e-7)));
    if (end <= start) return [];
    previousEnd = end;
    return [{ id: makeId(), track, start: start / fps, duration: (end - start) / fps, text: segment.text.trim(), fontSize: 6, color: "#ffffff", subtitleSource: source }];
  });
}
