import type { MusicDraft, MusicMode } from "./MusicGenerator";

export type MusicLimitMode = "auto" | "manual";
export type MusicParameters = { duration: number; seed: number; steps: number; tokens: number; durationMode: MusicLimitMode; tokensMode: MusicLimitMode };
export type MusicPreferences = MusicParameters & Omit<MusicDraft, "mode">;
// YuE2 emits its own end tokens. These are safety ceilings, not target lengths.
export const automaticMusicLimits = { maxDuration: 600, maxAbcTokens: 20000 };
export const defaultMusicParameters: MusicParameters = { duration: 20, seed: -1, steps: 16, tokens: 8192, durationMode: "auto", tokensMode: "auto" };

export function normalizeMusicPreferences(value: unknown, mode: MusicMode): MusicPreferences {
  const saved = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const defaults = mode === "instrumental" ? defaultMusicParameters : { ...defaultMusicParameters, duration: 120, steps: 32 };
  const number = (key: "duration" | "seed" | "steps" | "tokens", min: number, max: number) => typeof saved[key] === "number" && Number.isInteger(saved[key]) && Number(saved[key]) >= min && Number(saved[key]) <= max ? Number(saved[key]) : defaults[key];
  return {
    prompt: typeof saved.prompt === "string" ? saved.prompt : "", lyrics: typeof saved.lyrics === "string" ? saved.lyrics : "", audioPath: typeof saved.audioPath === "string" ? saved.audioPath : "",
    duration: number("duration", 1, 600), seed: number("seed", -1, 2147483647), steps: number("steps", 1, 100), tokens: number("tokens", 1, 20000),
    durationMode: saved.durationMode === "manual" ? "manual" : "auto", tokensMode: saved.tokensMode === "manual" ? "manual" : "auto",
  };
}

export function resolveMusicLimits(value: MusicParameters, mode: MusicMode, sourceDuration?: number) {
  const sourceLimit = sourceDuration && Number.isFinite(sourceDuration) && sourceDuration > 0 ? Math.max(1, Math.min(600, Math.ceil(sourceDuration))) : undefined;
  return {
    maxDuration: value.durationMode === "manual" ? value.duration : mode === "cover" && sourceLimit ? sourceLimit : automaticMusicLimits.maxDuration,
    maxAbcTokens: value.tokensMode === "manual" ? value.tokens : automaticMusicLimits.maxAbcTokens,
  };
}
