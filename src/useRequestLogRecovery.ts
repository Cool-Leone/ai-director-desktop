import { useSyncExternalStore } from "react";
import type { AiRequestLogEntry } from "./requestLogs";

// The operation outlives the log dialog. Different log entries for the same
// saved request must share one recovery, including after closing and reopening.
const running = new Map<string, Promise<void>>();
const errors = new Map<string, string>();
const importing = new Set<string>();
const subscribers = new Set<() => void>();
let snapshot = { running: new Set<string>(), importing: new Set<string>(), errors: new Map<string, string>() };

export function requestLogRecoveryKey(entry: AiRequestLogEntry): string {
  const input = (entry.request as { input?: Record<string, unknown> } | undefined)?.input;
  const requestId = typeof input?.requestId === "string" ? input.requestId
    : entry.error?.match(/云映\s*任务号[：:]\s*([A-Za-z0-9_-]+)/i)?.[1] ?? entry.id;
  return JSON.stringify([entry.projectId ?? input?.projectId, entry.command, input?.apiFormat, requestId]);
}

function publish() {
  snapshot = { running: new Set(running.keys()), importing: new Set(importing), errors: new Map(errors) };
  subscribers.forEach(notify => notify());
}
const subscribe = (notify: () => void) => {
  subscribers.add(notify);
  return () => { subscribers.delete(notify); };
};
const getSnapshot = () => snapshot;

function recover(entry: AiRequestLogEntry, action: () => Promise<void>, failure: string, kind: "recovery" | "import" = "recovery"): Promise<void> {
  const key = requestLogRecoveryKey(entry);
  const existing = running.get(key);
  if (existing) return existing;
  errors.delete(key);
  if (kind === "import") importing.add(key);
  const operation = Promise.resolve().then(action).catch(error => {
    errors.set(key, `${failure}：${String(error)}`);
    throw error;
  }).finally(() => {
    running.delete(key);
    importing.delete(key);
    publish();
  });
  running.set(key, operation);
  publish();
  return operation;
}

export function useRequestLogRecovery() {
  const active = useSyncExternalStore(subscribe, getSnapshot);
  return {
    isRunning: (entry: AiRequestLogEntry) => active.running.has(requestLogRecoveryKey(entry)),
    isImporting: (entry: AiRequestLogEntry) => active.importing.has(requestLogRecoveryKey(entry)),
    errorFor: (entry: AiRequestLogEntry) => active.errors.get(requestLogRecoveryKey(entry)),
    recover,
  };
}
