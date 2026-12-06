export type ChatAssetOrigin = { sessionId?: string; title: string };
type Message = {
  role: string;
  text: string;
  generatedImages?: string[];
  generatedVideos?: { localPath: string; sourceUrl: string }[];
  generatedAudio?: { id: string; path: string };
};
type Chat = { activeChatId?: string; messages: Message[]; chatHistory: { id: string; title: string; messages: Message[] }[] };
type Asset = { id: string; kind: string; url: string; source: string; prompt: string; localPath?: string; originalPath?: string; originUrl?: string; chatOrigin?: ChatAssetOrigin };
type VideoTask = { chatSessionId?: string; resultAssetId?: string; prompt: string; title: string };
const pathKey = (value: string) => /^(?:[A-Za-z]:[\\/]|\\\\)/.test(value) ? value.replace(/\\/g, "/").toLowerCase() : value;

// Match recorded outputs only. Reference attachments and unrelated generations never establish chat provenance.
export function retainChatAssetOrigins<T extends Asset>(assets: T[], chat?: Chat, tasks: VideoTask[] = []): T[] {
  const outputs = new Map<string, { origin: ChatAssetOrigin; prompt: string }>();
  const sessions = [...(chat?.chatHistory ?? []), ...(chat ? [{ id: chat.activeChatId, title: chat.messages.find(message => message.role === "user")?.text.slice(0, 24) || "未命名对话", messages: chat.messages }] : [])];
  for (const session of sessions) {
    let prompt = "";
    for (const message of session.messages) {
      if (message.role === "user") { prompt = message.text; continue; }
      if (message.role !== "assistant") continue;
      const record = { origin: { sessionId: session.id, title: session.title }, prompt };
      const add = (kind: string, value?: string) => { if (value) outputs.set(`${kind}:${pathKey(value)}`, record); };
      for (const image of message.generatedImages ?? []) { add("image", image); add("image", `image-${image}`); }
      for (const video of message.generatedVideos ?? []) { add("video", video.localPath); add("video", video.sourceUrl); add("video", `video-${video.localPath || video.sourceUrl}`); }
      if (message.generatedAudio) { add("audio", message.generatedAudio.id); add("audio", message.generatedAudio.path); }
    }
  }
  for (const task of tasks) {
    if (!task.chatSessionId || !task.resultAssetId) continue;
    outputs.set(`video:${pathKey(task.resultAssetId)}`, { origin: { sessionId: task.chatSessionId, title: sessions.find(session => session.id === task.chatSessionId)?.title ?? task.title }, prompt: task.prompt });
  }
  let changed = false;
  const next = assets.map(asset => {
    const record = [asset.id, asset.originalPath, asset.localPath, asset.originUrl, asset.url].filter((value): value is string => Boolean(value)).map(value => outputs.get(`${asset.kind}:${pathKey(value)}`)).find(Boolean);
    // These exact source labels are written by the chat audio generators. Older
    // projects can retain the output after its conversation has been removed.
    const legacyAudioOrigin = asset.kind === "audio" && /^.+ · (?:歌曲创作|纯音乐|歌曲翻唱|音频生成)$/.test(asset.source)
      ? { title: "音频生成对话" } : undefined;
    const origin = asset.chatOrigin && !asset.chatOrigin.sessionId && record?.origin.sessionId ? record.origin : asset.chatOrigin ?? record?.origin ?? (/^(?:当前对话|历史对话(?: ·|$))/.test(asset.source) ? { title: asset.source.replace(/^历史对话 · /, "") } : legacyAudioOrigin);
    const prompt = (!asset.prompt || /^AI 生成(?:图片|视频)$/.test(asset.prompt)) && record?.prompt ? record.prompt : asset.prompt;
    if (origin === asset.chatOrigin && prompt === asset.prompt) return asset;
    changed = true;
    return { ...asset, chatOrigin: origin, prompt };
  });
  return changed ? next : assets;
}
