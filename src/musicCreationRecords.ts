import type { MusicDraft } from "./MusicGenerator";

type MusicHistoryMessage = {
  musicDraft?: MusicDraft;
  musicRequestId?: string;
  generatedAudio?: { id: string; path: string; requestId?: string; draft?: MusicDraft };
};
type MusicAssetRecord = { id: string; kind: string; url: string; localPath?: string; originalPath?: string; musicDraft?: MusicDraft };
const pathKey = (path?: string) => path?.replace(/\\/g, "/").toLowerCase();
const isDraft = (draft?: MusicDraft): draft is MusicDraft => Boolean(draft && ["song", "instrumental", "cover", "audio"].includes(draft.mode) && [draft.prompt, draft.lyrics, draft.audioPath].every(value => typeof value === "string"));

// Recover only through a recorded output identity and its request, never names or style text.
export function recoverMusicDraft(asset: MusicAssetRecord, conversations: MusicHistoryMessage[][]): MusicDraft | undefined {
  if (isDraft(asset.musicDraft)) return asset.musicDraft;
  if (asset.kind !== "audio") return;
  const messages = conversations.flat();
  const byId = messages.filter(message => message.generatedAudio?.id === asset.id);
  const paths = [asset.localPath, asset.originalPath, asset.url].map(pathKey).filter(Boolean);
  const matches = byId.length ? byId : messages.filter(message => message.generatedAudio && paths.includes(pathKey(message.generatedAudio.path)));
  const candidates: MusicDraft[] = [];
  for (const match of matches) {
    const result = match.generatedAudio!;
    if (isDraft(result.draft)) { candidates.push(result.draft); continue; }
    const requestId = result.requestId || match.musicRequestId;
    if (!requestId) continue;
    for (const message of messages) {
      if (message.musicRequestId === requestId && isDraft(message.musicDraft)) candidates.push(message.musicDraft);
    }
  }
  if (!candidates.length) return;
  const first = candidates[0];
  if (!candidates.every(draft => draft.mode === first.mode && draft.prompt === first.prompt && draft.lyrics === first.lyrics && draft.audioPath === first.audioPath)) return;
  return { ...first };
}

export function recoverMusicAssetRecords<T extends MusicAssetRecord>(assets: T[], conversations: MusicHistoryMessage[][]): T[] {
  let changed = false;
  const next = assets.map(asset => {
    if (asset.kind !== "audio" || isDraft(asset.musicDraft)) return asset;
    const musicDraft = recoverMusicDraft(asset, conversations);
    if (!musicDraft) return asset;
    changed = true;
    return { ...asset, musicDraft };
  });
  return changed ? next : assets;
}
