import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { aiRequestNotSent, type AiRequestLogEntry, type WebAccountSnapshot } from "./requestLogs";

export type WebConversationState = { ready: boolean; canOpenTaskPage?: boolean; account?: WebAccountSnapshot };

export function webConversationRequest(entry: AiRequestLogEntry) {
  if (entry.command !== "chat_deepseek_web") return undefined;
  const input = (entry.request as { input?: Record<string, unknown> } | undefined)?.input;
  return { requestId: typeof input?.requestId === "string" ? input.requestId : "", projectId: entry.projectId ?? (typeof input?.projectId === "string" ? input.projectId : undefined), logId: entry.id };
}

export function WebConversationButton({ entry }: { entry: AiRequestLogEntry }) {
  const request = webConversationRequest(entry);
  const unassigned = aiRequestNotSent(entry) && !entry.doubaoAccount?.accountId;
  const [ready, setReady] = useState(false);
  const [taskPage, setTaskPage] = useState(false);
  const [opening, setOpening] = useState(false);
  const [hint, setHint] = useState("等待对话建立");
  const [message, setMessage] = useState("");
  const running = useRef(false);
  const requestId = request?.requestId, projectId = request?.projectId, logId = request?.logId;
  useEffect(() => {
    let disposed = false, checking = false;
    setReady(false); setTaskPage(false); setMessage(""); setHint(requestId ? "等待对话建立" : "旧记录缺少任务编号，无法定位原对话");
    if (!requestId || unassigned) return;
    const check = async () => {
      if (checking) return;
      checking = true;
      try {
        const state = await invoke<WebConversationState>("get_deepseek_request_conversation", { requestId, projectId, logId });
        if (!disposed) { setReady(state.ready || Boolean(state.canOpenTaskPage)); setTaskPage(!state.ready && Boolean(state.canOpenTaskPage)); setHint(state.ready ? "在原账号的独立浏览器显示此任务对话" : state.canOpenTaskPage ? "显示原账号的任务标签页，正式对话地址尚未确认" : "等待对话建立"); }
      } catch (error) { if (!disposed) { setReady(false); setHint(`暂时无法读取原对话：${String(error)}`); } }
      finally { checking = false; }
    };
    void check();
    const timer = window.setInterval(() => void check(), 3000);
    return () => { disposed = true; window.clearInterval(timer); };
  }, [requestId, projectId, logId, unassigned]);
  if (!request) return null;
  if (unassigned) return <span className="web-conversation-open"><small>本次未发送，未建立 DeepSeek 对话</small></span>;
  const open = async () => {
    if (running.current || !ready) return;
    running.current = true; setOpening(true); setMessage("");
    try { await invoke("open_deepseek_web", request); }
    catch (error) { setMessage(`打开 DeepSeek 对话失败：${String(error)}`); }
    finally { running.current = false; setOpening(false); }
  };
  return <span className="web-conversation-open"><button type="button" className="outline-action" disabled={!ready || opening} title={hint} onClick={() => void open()}>{opening ? "正在打开…" : taskPage ? "打开任务页面" : "打开 DeepSeek 对话"}</button>{taskPage && <small>正式对话地址尚未确认</small>}{!ready && <small>{hint.startsWith("暂时") ? "原对话暂不可用" : hint}</small>}{message && <small role="status">{message}</small>}</span>;
}
