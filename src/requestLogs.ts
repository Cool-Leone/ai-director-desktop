export type WebAccountSnapshot = {
  accountId?: string;
  accountName?: string;
  accountIdentity?: string;
  browserProfileId?: string;
  targetId?: string;
  conversationUrl?: string;
  failureCode?: string;
  allocationError?: string;
  accountAttempts?: { accountId: string; accountName: string; reason: string; sentAt?: string }[];
};
export function webAccountLabel(account?: WebAccountSnapshot) {
  const name = account?.accountName || account?.accountIdentity;
  return name ? `${name}${account?.accountIdentity && account.accountIdentity !== name ? `（${account.accountIdentity}）` : ""}` : account?.accountId ? "旧记录未保存账号名称" : "尚未分配账号";
}
export type AiRequestLogEntry = {
  id: string;
  createdAt: string;
  createdAtIso?: string;
  projectName?: string;
  projectId?: string;
  chapterId?: string;
  shotId?: string;
  storyboardKind?: "video" | "position-video";
  shotNumber?: number | string;
  references?: AiRequestReference[];
  startedAtTick: number;
  finishedAt?: string;
  finishedAtIso?: string;
  durationSeconds?: number;
  source: string;
  command: string;
  provider: string;
  model: string;
  baseUrl: string;
  request: unknown;
  status: "pending" | "success" | "error" | "interrupted" | "uncertain" | "stopped";
  error?: string;
  response?: string;
  progress?: string;
  webPhase?: "preparing" | "confirming" | "generating" | "reading";
  /** 历史字段名，现承载 DeepSeek 网页账号快照，保持与后端日志格式兼容。 */
  doubaoAccount?: WebAccountSnapshot;
  manualImageImport?: { assetIds: string[]; importedAt: string };
};
export type AiRequestReference = { number: number; name: string; path?: string };
export type AiRequestLogContext = Pick<AiRequestLogEntry, "chapterId" | "shotId" | "shotNumber" | "references" | "storyboardKind">;
export type AiRequestLogStart = Omit<AiRequestLogEntry, "id" | "createdAt" | "createdAtIso" | "projectName" | "projectId" | "startedAtTick" | "finishedAt" | "finishedAtIso" | "durationSeconds" | "status" | "error">;

export function cancellableAiCommand(command: string) {
  return ["chat_with_model", "generate_framework", "generate_outline", "generate_outline_summary", "regenerate_outline_chapter", "generate_chapter_content", "generate_chapter_script"].includes(command);
}

export function aiRequestOutcomeStatus(entry: Pick<AiRequestLogEntry, "command" | "request">, status: AiRequestLogEntry["status"], error?: string): AiRequestLogEntry["status"] {
  if (status === "error" && entry.command === "chat_deepseek_web" && /DeepSeek 发送结果待核对：/.test(error ?? "")) return "uncertain";
  return status;
}

export function restoreAiRequestLogs(entries: AiRequestLogEntry[]): AiRequestLogEntry[] {
  return entries.map(entry => {
    if (["pending", "interrupted"].includes(entry.status) && entry.doubaoAccount?.allocationError) {
      const end = entry.finishedAtIso ?? new Date().toISOString();
      const elapsed = (Date.parse(end) - Date.parse(entry.createdAtIso ?? "")) / 1000;
      return { ...entry, request: redactAiRequestValue(entry.request), status: "error" as const, progress: undefined,
        error: entry.doubaoAccount.allocationError, finishedAtIso: end, finishedAt: new Date(end).toLocaleTimeString("zh-CN", { hour12: false }),
        durationSeconds: Number.isFinite(elapsed) ? Math.max(0, Math.round(elapsed)) : entry.durationSeconds };
    }
    return { ...entry, request: redactAiRequestValue(entry.request), status: aiRequestOutcomeStatus(entry, entry.status, entry.error), ...(["success", "uncertain"].includes(aiRequestOutcomeStatus(entry, entry.status, entry.error)) ? { progress: undefined } : {}), ...(entry.status === "pending" ? {
    status: "interrupted" as const,
    error: "应用刷新或重启，已中断对此请求的跟踪，生成结果未知。服务端任务可能仍在运行，请检查供应商结果；未自动重复提交。",
    } : {}) };
  });
}

export function aiRequestNotSent(entry: Pick<AiRequestLogEntry, "status" | "error">) {
  return entry.status === "error" && /^(?:Error:\s*)?未发送[：:]/.test(entry.error ?? "");
}
export function aiRequestLogLocalDeletion(entry: Pick<AiRequestLogEntry, "status" | "command" | "request">) {
  const input = (entry.request as { input?: { apiFormat?: string } } | undefined)?.input;
  return entry.status === "interrupted"
    && entry.command !== "chat_local_language" && entry.command !== "chat_deepseek_web";
}
export function aiRequestPreparationFailed(_entry: AiRequestLogEntry) {
  return false;
}
export function aiRequestLogStatus(entry: AiRequestLogEntry) {
  if (entry.manualImageImport) return `已手动导入 · ${entry.manualImageImport.assetIds.length} 张`;
  if (entry.status === "stopped") return "已终止";
  if (entry.error?.startsWith("停止未确认：")) return "本地已停 · 网页待核对";
  if (aiRequestPreparationFailed(entry)) return "准备失败 · 未发送";
  if (entry.command === "chat_deepseek_web") {
    if (entry.status === "pending") return entry.webPhase === "confirming" ? "发送确认中" : entry.webPhase === "generating" ? "生成中" : entry.webPhase === "reading" ? "读取回复中" : "准备中";
    if (entry.status === "error" && /网页回复读取异常：/.test(entry.error ?? "")) return "已发送 · 回复读取异常";
  }
  if (aiRequestNotSent(entry)) return /账号均忙碌/.test(entry.error ?? "") ? "未发送 · 账号忙碌" : "未发送 · 无可用账号";
  return aiRequestStatusLabel(entry.status);
}

export function aiRequestStatusLabel(status?: AiRequestLogEntry["status"]): string {
  return status === "stopped" ? "已终止" : status === "pending" ? "发送中" : status === "success" ? "已完成" : status === "uncertain" ? "回执待确认" : status === "interrupted" ? "运行中断 · 结果未知" : "失败";
}

export function redactAiRequestValue(value: unknown, key = ""): unknown {
  if (/api.?key|access.?key|authorization|access.?token|secret|password/i.test(key)) return "[已隐藏]";
  if (typeof value === "string") return /^data:/i.test(value) ? `[${/^data:image\//i.test(value) ? "图片" : "数据"}附件，${value.length.toLocaleString("zh-CN")} 字符]` : value;
  if (Array.isArray(value)) return value.map(item => redactAiRequestValue(item, key));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([childKey, childValue]) => [childKey, redactAiRequestValue(childValue, childKey)]));
  return value;
}
