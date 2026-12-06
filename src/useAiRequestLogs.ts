import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { aiRequestLogLocalDeletion, aiRequestOutcomeStatus, redactAiRequestValue, restoreAiRequestLogs, type AiRequestLogEntry, type AiRequestLogStart } from "./requestLogs";
import { webConversationRequest, type WebConversationState } from "./WebConversationButton";
import { requestLogRecoveryKey } from "./useRequestLogRecovery";

const previewStorageKey = "ai-director-request-logs-v1";
const native = () => "__TAURI_INTERNALS__" in window;
async function readLogs(): Promise<AiRequestLogEntry[]> {
  const entries = native() ? await invoke<AiRequestLogEntry[]>("load_ai_request_logs") : JSON.parse(localStorage.getItem(previewStorageKey) ?? "[]");
  if (!Array.isArray(entries)) throw Error("本地 API 日志格式无效");
  return entries;
}
async function saveLog(entry: AiRequestLogEntry) {
  if (native()) return invoke<void>("save_ai_request_log", { entry });
  const entries = await readLogs();
  localStorage.setItem(previewStorageKey, JSON.stringify([entry, ...entries.filter(item => item.id !== entry.id)]));
}
type DeleteResult = { deleted: string[]; failed: { id: string; error: string }[] };
async function removeLogs(ids: string[]): Promise<DeleteResult> {
  if (native()) return invoke<DeleteResult>("delete_ai_request_logs", { ids });
  const entries = await readLogs();
  const failed = entries.filter(entry => ids.includes(entry.id) && !aiRequestLogLocalDeletion(entry) && ["pending", "uncertain", "interrupted"].includes(entry.status)).map(entry => ({ id: entry.id, error: "预览模式无法停止后台任务，记录已保留。" }));
  const deleted = ids.filter(id => !failed.some(item => item.id === id));
  localStorage.setItem(previewStorageKey, JSON.stringify(entries.filter(item => !deleted.includes(item.id))));
  return { deleted, failed };
}

export function useAiRequestLogs(project?: { id: string; name: string } | null) {
  const [entries, setEntries] = useState<AiRequestLogEntry[]>([]);
  const [storageError, setStorageError] = useState("");
  const records = useRef<AiRequestLogEntry[]>([]);
  const loading = useRef<Promise<void> | null>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const update = useCallback((items: AiRequestLogEntry[]) => { records.current = items; setEntries(items); }, []);
  const ready = useCallback(() => {
    if (!loading.current) loading.current = readLogs().then(async saved => {
      const restored = restoreAiRequestLogs(saved);
      update(restored);
      // Persist the unknown result once; later restarts keep this status.
      for (const entry of restored) {
        const previous = saved.find(item => item.id === entry.id);
        if (previous?.status !== entry.status || previous?.progress !== entry.progress) await saveLog(entry);
      }
    }).catch(error => { setStorageError(`API 日志读取失败：${String(error)}。未覆盖本地记录，请重启后重试。`); throw error; });
    return loading.current;
  }, [update]);
  useEffect(() => { void ready().catch(() => {}); }, [ready]);
  useEffect(() => {
    if (!native()) return;
    let disposed = false;
    const subscriptions = ["deepseek-chat-progress"].map(name => listen<{ requestId: string; message: string; text?: string; phase?: AiRequestLogEntry["webPhase"]; account?: AiRequestLogEntry["doubaoAccount"] }>(name, ({ payload }) => {
      if (disposed) return;
      update(records.current.map(entry => {
        const request = entry.request as { input?: { requestId?: string } } | undefined;
        if (entry.status !== "pending" || request?.input?.requestId !== payload.requestId) return entry;
        const web = entry.command === "chat_deepseek_web";
        const phase = payload.phase ?? (payload.text ? "generating" : /已发送|正在回复/.test(payload.message) ? "generating" : undefined);
        return { ...entry, progress: payload.message, ...(web ? { webPhase: phase ?? entry.webPhase, doubaoAccount: payload.account ?? entry.doubaoAccount } : {}) };
      }));
    }));
    subscriptions.forEach(subscription => void subscription.catch(() => {}));
    return () => { disposed = true; subscriptions.forEach(subscription => void subscription.then(unlisten => unlisten()).catch(() => {})); };
  }, [update]);
  const enqueue = useCallback(<T,>(operation: () => Promise<T>, reportSaveFailure = true) => {
    const result = queue.current.then(async () => { await ready(); const value = await operation(); if (reportSaveFailure) setStorageError(""); return value; });
    queue.current = result.catch(error => { if (reportSaveFailure) setStorageError(`API 日志保存失败：${String(error)}。记录可能尚未保存，请勿关闭应用。`); });
    return result;
  }, [ready]);
  const start = async (input: AiRequestLogStart): Promise<string> => {
    const date = new Date();
    const entry: AiRequestLogEntry = { ...input, request: redactAiRequestValue(input.request), id: `ai-request-${crypto.randomUUID()}`,
      createdAt: date.toLocaleTimeString("zh-CN", { hour12: false }), createdAtIso: date.toISOString(),
      projectId: project?.id, projectName: project?.name, startedAtTick: performance.now(), status: "pending" };
    // Save before submitting: even a restart during generation retains its record.
    await enqueue(async () => { await saveLog(entry); update([entry, ...records.current]); });
    return entry.id;
  };
  const finish = async (id: string, status: "success" | "error", error?: string, response?: string): Promise<void> => {
    const date = new Date(), tick = performance.now();
    try {
      await enqueue(async () => {
        const previous = records.current.find(item => item.id === id);
        if (!previous) return;
        let doubaoAccount = previous.doubaoAccount;
        const request = webConversationRequest(previous);
        if (native() && request?.requestId) {
          try { doubaoAccount = (await invoke<WebConversationState>("get_deepseek_request_conversation", request)).account ?? doubaoAccount; }
          catch { /* Keep the request outcome even when the task record is unavailable. */ }
        }
        if (previous.manualImageImport || previous.status === "stopped" || previous.error?.startsWith("停止未确认：")) return;
        const outcome = aiRequestOutcomeStatus(previous, status, error);
        const entry = { ...previous, ...(response !== undefined ? { response: redactAiRequestValue(response) as string } : {}), doubaoAccount, status: outcome, progress: undefined, webPhase: undefined, finishedAt: date.toLocaleTimeString("zh-CN", { hour12: false }), finishedAtIso: date.toISOString(),
          durationSeconds: Math.max(0, Math.round((tick - previous.startedAtTick) / 1000)), error };
        update(records.current.map(item => item.id === id ? entry : item));
        await saveLog(entry);
      });
    } catch { /* Report persistence errors without discarding a generated result. */ }
  };
  const checkpoint = (id: string, response: string | undefined, progress: string) => enqueue(async () => {
    const previous = records.current.find(entry => entry.id === id);
    if (!previous || previous.status === "stopped" || previous.error?.startsWith("停止未确认：")) throw Error("已停止请求，原回复不会自动应用。");
    const entry: AiRequestLogEntry = { ...previous, status: "pending", error: undefined, progress,
      ...(response === undefined ? {} : { response: redactAiRequestValue(response) as string }) };
    // Do not begin parsing or a repair call until the original reply is durable.
    await saveLog(entry);
    update(records.current.map(item => item.id === id ? entry : item));
  });
  const remove = async (ids: string[]): Promise<void> => {
    await enqueue(async () => {
      const targets = ids.filter(id => records.current.some(entry => entry.id === id));
      const result = await removeLogs(targets);
      update(records.current.filter(entry => !result.deleted.includes(entry.id)));
      if (result.failed.length && native()) {
        const saved = await readLogs();
        update(records.current.map(entry => saved.find(item => item.id === entry.id && item.error?.startsWith("停止未确认：")) ?? entry));
      }
      if (result.failed.length) throw Error(result.failed.map(item => `${records.current.find(entry => entry.id === item.id)?.source ?? item.id}：${item.error}`).join("\n"));
    }, false);
  };
  const stop = async (id: string): Promise<void> => {
    let failure: unknown;
    await enqueue(async () => {
      const previous = records.current.find(entry => entry.id === id);
      if (!previous || !["pending", "uncertain", "interrupted"].includes(previous.status)) return;
      try {
        if (!native()) throw Error("预览模式无法终止后台任务，记录已保留。");
        const stopped = await invoke<AiRequestLogEntry>("stop_ai_request_log", { id });
        update(records.current.map(entry => entry.id === id ? stopped : entry));
      } catch (error) {
        failure = error;
        if (native()) {
          const saved = await readLogs();
          update(records.current.map(entry => entry.id === id ? saved.find(item => item.id === id) ?? entry : entry));
        }
      }
    }, false);
    if (failure) throw failure;
  };
  const recordImageImport = (target: AiRequestLogEntry, manualImageImport: NonNullable<AiRequestLogEntry["manualImageImport"]>) => enqueue(async () => {
    for (const previous of records.current.filter(entry => requestLogRecoveryKey(entry) === requestLogRecoveryKey(target))) {
      // Preserve the original error and timing as a record of the automation failure.
      const entry: AiRequestLogEntry = { ...previous, status: previous.status === "stopped" ? "stopped" : "success", progress: undefined, webPhase: undefined, manualImageImport };
      await saveLog(entry);
      update(records.current.map(item => item.id === entry.id ? entry : item));
    }
  });
  return { entries, storageError, start, finish, checkpoint, remove, stop, recordImageImport };
}
