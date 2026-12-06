export const webGenerationCommands = ["generate_framework", "generate_outline", "generate_outline_summary", "regenerate_outline_chapter", "generate_chapter_content", "generate_chapter_script", "chat_with_model", "chat_local_language"];

export type WebGenerationRecord = { command: string; input: Record<string, unknown>; source: string; chapterId?: string; snapshot?: string };
export type WebGenerationJob = { id: string; source: string; command: string; stopped: boolean; background?: boolean; logId?: string; rootLogId?: string; status: string };

// Compare only story inputs and the destination; chat history and unrelated media can change freely.
export function generationSnapshot(content: { workName?: string; theme?: string; storyTheme?: unknown; framework?: string; frameworkSections?: unknown; creationCategory?: string; outlineBatchState?: unknown; outline: { id: string }[] }, command: string, chapterId?: string) {
  if (command.startsWith("chat_")) return undefined;
  return JSON.stringify({ creationCategory: content.creationCategory, outlineBatchState: ["generate_outline", "generate_outline_summary"].includes(command) ? content.outlineBatchState : undefined, workName: content.workName, theme: content.theme, storyTheme: content.storyTheme,
    framework: content.framework, frameworkSections: content.frameworkSections,
    outline: command === "generate_framework" ? undefined : ["generate_outline", "generate_outline_summary"].includes(command) ? content.outline : content.outline.find(node => node.id === chapterId) });
}

export function webGenerationInput(projectId: string, service: { id: string; baseUrl: string; agentApiFormat?: string; deepseekThinking?: boolean; deepseekSearch?: boolean }, requestId: string, prepared: { prompt: string; referenceImages: string[] }, generation: WebGenerationRecord) {
  const common = { projectId, serviceId: service.id, sessionId: requestId, requestId, baseUrl: service.baseUrl, prompt: prepared.prompt, generation };
  if (service.agentApiFormat === "deepseek-web-chat") return { ...common, thinking: Boolean(service.deepseekThinking), search: Boolean(service.deepseekSearch), attachments: prepared.referenceImages.map((dataUrl, index) => {
    const mime = dataUrl.match(/^data:(image\/[^;]+);base64,/i)?.[1];
    if (!mime) throw new Error("网页版参考图格式无效。");
    const extension = mime === "image/jpeg" ? "jpg" : mime.split("/")[1];
    return { name: `reference-${index + 1}.${extension}`, kind: "image", path: "", size: 0, dataUrl };
  }) };
  if (prepared.referenceImages.length > 9) throw new Error("网页生成最多支持 9 张参考图。");
  return { ...common, messageText: prepared.prompt, history: [], referenceImages: prepared.referenceImages };
}
