type ImageMessage = { role: "user" | "assistant"; text: string; imageRequestId?: string; generatedImages?: string[] };

export function isImageRequestMessage(message: ImageMessage, requestId: string): boolean {
  return message.imageRequestId === requestId || (message.role === "assistant" && message.text.startsWith("请求失败：")
    && message.text.match(/图片任务号[：:]\s*([A-Za-z0-9-]+)/)?.[1] === requestId);
}

export function imageRequestChatId<T extends ImageMessage>(current: { id: string; messages: T[] }, history: { id: string; messages: T[] }[], requestId: string, recordedSessionId?: string): string | undefined {
  const sessions = [current, ...history.filter(session => session.id !== current.id)];
  if (recordedSessionId) return sessions.find(session => session.id === recordedSessionId)?.id;
  const matches = sessions.filter(session => session.messages.some(message => isImageRequestMessage(message, requestId)));
  // Legacy logs have no chat ID. Recover only a unique task marker, never a prompt match.
  return matches.length === 1 ? matches[0].id : undefined;
}

export function mergeImageRequestReply<T extends ImageMessage>(messages: T[], requestId: string, result: T): T[] {
  const index = messages.findIndex(message => message.role === "assistant" && isImageRequestMessage(message, requestId));
  if (index >= 0) return messages.map((message, i) => i === index ? result : message);
  const userIndex = messages.findIndex(message => message.role === "user" && isImageRequestMessage(message, requestId));
  // The request may have been interrupted before an assistant placeholder was saved.
  return userIndex >= 0 ? [...messages.slice(0, userIndex + 1), result, ...messages.slice(userIndex + 1)] : [...messages, result];
}
