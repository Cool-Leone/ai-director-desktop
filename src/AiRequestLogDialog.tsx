import { useEffect, useRef, useState } from "react";
import { aiRequestLogLocalDeletion, aiRequestLogStatus, aiRequestNotSent, cancellableAiCommand, webAccountLabel, redactAiRequestValue, type AiRequestLogEntry, type WebAccountSnapshot } from "./requestLogs";
import { webConversationRequest, WebConversationButton, type WebConversationState } from "./WebConversationButton";
import { useRequestLogRecovery } from "./useRequestLogRecovery";
import { invoke } from "@tauri-apps/api/core";

function compactLogTime(value?: string, otherValue?: string, missing = "未记录") {
  const date = new Date(value ?? ""), other = new Date(otherValue ?? "");
  if (!Number.isFinite(date.getTime())) return missing;
  const time = date.toLocaleTimeString("zh-CN", { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" });
  if (!Number.isFinite(other.getTime()) || date.toDateString() === other.toDateString()) return time;
  const day = date.toLocaleDateString("zh-CN", { month: "2-digit", day: "2-digit", ...(date.getFullYear() !== other.getFullYear() ? { year: "2-digit" } : {}) });
  return `${day} ${time}`;
}

export function AiRequestLogDialog({ entries, projectName, onClose, onClear, onDeleteApi, onStopApi, onRecoverVideoTask, onReviewChapterReply }: {
  entries: AiRequestLogEntry[];
  projectName?: string;
  onClose: () => void;
  onClear: (ids: string[]) => void | Promise<void>;
  onDeleteApi: (id: string) => void | Promise<void>;
  onStopApi?: (id: string) => Promise<void>;
  onRecoverVideoTask?: (entry: AiRequestLogEntry) => Promise<void>;
  onReviewChapterReply?: (entry: AiRequestLogEntry) => Promise<void>;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [copied, setCopied] = useState<"prompt" | "request" | "snapshot" | null>(null);
  const recovery = useRequestLogRecovery();
  const [deleting, setDeleting] = useState(false);
  const [stoppingId, setStoppingId] = useState<string | null>(null);
  const stopping = useRef(false), deleteRunning = useRef(false);
  const locked = deleting || stoppingId !== null;
  const [nowTick, setNowTick] = useState(() => performance.now());
  const [now, setNow] = useState(() => Date.now());
  const dialog = useRef<HTMLElement>(null);
  const [liveAccounts, setLiveAccounts] = useState<Record<string, WebAccountSnapshot>>({});
  useEffect(() => {
    let disposed = false, checking = false;
    const candidates = entries.filter(entry => webConversationRequest(entry)?.requestId && (!entry.doubaoAccount || entry.status === "pending"));
    const check = async () => {
      if (checking) return;
      checking = true;
      const results = await Promise.allSettled(candidates.map(async entry => {
        const state = await invoke<WebConversationState>("get_deepseek_request_conversation", webConversationRequest(entry)!);
        return { id: entry.id, account: state.account };
      }));
      if (!disposed) setLiveAccounts(previous => {
        const next = { ...previous };
        for (const result of results) if (result.status === "fulfilled" && result.value.account) next[result.value.id] = result.value.account;
        return next;
      });
      checking = false;
    };
    if (candidates.length) void check();
    const timer = candidates.some(entry => entry.status === "pending") ? window.setInterval(() => void check(), 3000) : undefined;
    return () => { disposed = true; window.clearInterval(timer); };
  }, [entries]);
  const accountFor = (entry: AiRequestLogEntry) => entry.status === "pending" ? liveAccounts[entry.id] ?? entry.doubaoAccount : entry.doubaoAccount ?? liveAccounts[entry.id];
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    dialog.current?.focus();
    return () => previous?.focus();
  }, []);
  const hasPending = entries.some(entry => entry.status === "pending");
  useEffect(() => {
    if (!hasPending) return;
    setNow(Date.now());
    const timer = window.setInterval(() => { setNowTick(performance.now()); setNow(Date.now()); }, 1000);
    return () => window.clearInterval(timer);
  }, [hasPending]);
  const rows = entries.map(entry => ({ id: entry.id, entry, createdAt: Date.parse(entry.createdAtIso ?? "") || 0 })).sort((a, b) => b.createdAt - a.createdAt);
  const selected = rows.find(row => row.id === selectedId) ?? rows[0];
  const rowBusy = (row: typeof rows[number]) => !row.entry.manualImageImport && !aiRequestLogLocalDeletion(row.entry) && ["pending", "uncertain", "interrupted"].includes(row.entry.status);
  const deleteLabel = (row: typeof rows[number]) => rowBusy(row) && !row.entry.error?.startsWith("停止未确认：") ? "停止并删除" : "删除记录";
  const stopRow = async (row: typeof rows[number]) => {
    if (stopping.current || deleteRunning.current || !rowBusy(row) || !onStopApi || recovery.isImporting(row.entry)) return;
    stopping.current = true; setStoppingId(row.id); setSelectedId(row.id);
    try { await onStopApi(row.entry.id); }
    catch (error) { window.alert(`终止未确认，记录已保留：${String(error)}`); }
    finally { stopping.current = false; setStoppingId(null); }
  };
  const canClear = rows.length > 0;
  const deleteRow = async (row: typeof rows[number]) => {
    if (deleting || deleteRunning.current || stopping.current || recovery.isImporting(row.entry)) return;
    const notice = aiRequestLogLocalDeletion(row.entry)
      ? "应用刷新或重启后已无法确认服务端任务状态，此操作只删除本地日志，不会自动取消服务端任务。"
      : cancellableAiCommand(row.entry.command)
        ? "运行中的请求会先停止本地等待并阻止结果回填，再删除日志；服务端可能仍在生成。"
        : "运行中的任务会先停止，确认停止后才删除；无法确认停止的记录会保留并说明原因。";
    if (!window.confirm(`${deleteLabel(row)}“${row.entry.source}”的任务记录？\n${notice}已保存的素材、分镜关联和网页对话会保留。`)) return;
    deleteRunning.current = true; setDeleting(true);
    try {
      await onDeleteApi(row.entry.id);
      if (selected?.id === row.id) {
        const index = rows.findIndex(item => item.id === row.id);
        setSelectedId(rows[index + 1]?.id ?? rows[index - 1]?.id ?? null);
      }
    } catch (error) { window.alert(`删除记录失败：${String(error)}`); }
    finally { deleteRunning.current = false; setDeleting(false); }
  };
  const clearLogs = async () => {
    if (deleting || deleteRunning.current || stopping.current || !canClear) return;
    if (!window.confirm(`清空${projectName ? `项目“${projectName}”的` : ""}${rows.length} 条 API 日志？\n运行中的请求会停止本地等待并阻止结果回填，服务端可能仍在生成。已中断且无法跟踪的 API 请求仅删除本地日志。此操作无法撤销。`)) return;
    deleteRunning.current = true; setDeleting(true);
    try { await onClear(rows.map(row => row.entry.id)); setSelectedId(null); }
    catch (error) { window.alert(`清空日志失败：${String(error)}`); }
    finally { deleteRunning.current = false; setDeleting(false); }
  };
  const entry = selected?.entry;
  const recoveringEntry = Boolean(entry && recovery.isRunning(entry));
  const recoverEntry = async (target: AiRequestLogEntry, failure: string) => {
    if (!onRecoverVideoTask || recovery.isRunning(target)) return;
    try { await recovery.recover(target, () => onRecoverVideoTask(target), failure); }
    catch { /* The task retains its error for the next time the dialog opens. */ }
  };
  const account = entry ? accountFor(entry) : undefined;
  const accountAttempts = account?.accountAttempts ?? [];
  const routeAccounts = [...accountAttempts.map(attempt => ({ id: attempt.accountId, name: attempt.accountName || "未记录名称" })), { id: account?.accountId, name: webAccountLabel(account) }];
  const accountRoute = routeAccounts.filter((value, index) => !index || value.id !== routeAccounts[index - 1].id).map(value => value.name).join(" → ");
  const requestValue = entry ? redactAiRequestValue(entry.request) : undefined;
  const requestRecord = requestValue && typeof requestValue === "object" ? requestValue as Record<string, unknown> : undefined;
  const yunyingTaskId = entry?.error?.match(/云映任务号[：:]\s*([A-Za-z0-9_-]+)/i)?.[1];
  const input = requestRecord?.input;
  const requestInput = input && typeof input === "object" ? input as Record<string, unknown> : undefined;
  const generation = entry?.command === "chat_deepseek_web" && requestInput?.generation && typeof requestInput.generation === "object"
    ? requestInput.generation as Record<string, unknown> : undefined;
  const { snapshot: localSnapshot, ...generationParameters } = generation ?? {};
  let snapshotValue = localSnapshot;
  if (typeof snapshotValue === "string") { try { snapshotValue = JSON.parse(snapshotValue); } catch { /* plain text snapshot */ } }
  const snapshotText = typeof snapshotValue === "string" ? snapshotValue : JSON.stringify(redactAiRequestValue(snapshotValue), null, 2);
  const requestText = entry ? JSON.stringify(generation ? { ...requestRecord, input: { ...requestInput, generation: generationParameters } } : requestValue, null, 2) : "";
  const manjuRequestId = input && typeof input === "object" && (input as Record<string, unknown>).apiFormat === "manju" && entry?.status !== "success" && entry?.status !== "pending" ? (input as Record<string, unknown>).requestId as string | undefined : undefined;
  const chatRequestId = entry?.command === "chat_deepseek_web" && input && typeof input === "object" && entry?.status !== "success" && entry?.status !== "pending" ? (input as Record<string, unknown>).requestId as string | undefined : undefined;
  const completedWebGeneration = entry?.status === "success" && entry.command === "chat_deepseek_web" && input && typeof input === "object" && Boolean((input as Record<string, unknown>).generation);
  const chapterGeneration = (generation ?? requestInput?.chapterGeneration) as { command?: string } | undefined;
  const chapterRecovery = chapterGeneration?.command === "generate_chapter_content" && entry?.status !== "pending" && entry?.status !== "success" && entry?.status !== "stopped";
  const stopRequested = entry?.status === "stopped" || Boolean(entry?.error?.startsWith("停止未确认："));
  const recoverTaskId = stopRequested ? undefined : chatRequestId ?? manjuRequestId ?? yunyingTaskId;
  const promptValue = input && typeof input === "object" ? (input as Record<string, unknown>).prompt : requestRecord?.prompt;
  const promptText = typeof promptValue === "string" ? promptValue : undefined;
  const copyContent = async (kind: "prompt" | "request" | "snapshot") => {
    try { await navigator.clipboard.writeText(kind === "prompt" ? promptText ?? "" : kind === "snapshot" ? snapshotText ?? "" : requestText); setCopied(kind); }
    catch { window.alert("无法复制请求内容，请检查系统剪贴板权限。"); }
  };
  useEffect(() => { setCopied(null); }, [selected?.id]);
  return <div className="ai-request-log-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <section ref={dialog} tabIndex={-1} className="ai-request-log-dialog" role="dialog" aria-modal="true" aria-labelledby="ai-request-log-title" onKeyDown={event => {
      if (event.key === "Escape") { event.stopPropagation(); onClose(); }
    }}>
      <header className="ai-request-log-heading"><div><h2 id="ai-request-log-title">请求日志</h2><p>API 日志保存在本地，刷新和重启后保留。</p></div><div><button type="button" className="outline-action" disabled={deleting || stoppingId !== null || !canClear} onClick={() => void clearLogs()}>{deleting ? "正在停止并删除…" : "清空 API 日志"}</button><button type="button" className="icon-button" aria-label="关闭请求日志" onClick={onClose}>×</button></div></header>
      <div className="ai-request-log-filters" role="group" aria-label="日志类型"><button type="button" disabled={locked} aria-pressed className="active">API 请求<span>{entries.length}</span></button>{projectName && <span className="request-log-project">项目：{projectName}</span>}</div>
      <div className="ai-request-log-body">
        {rows.length === 0 ? <div className="ai-request-log-empty"><strong>暂无 API 请求</strong><span>对话、生成或准备网页任务后，记录会显示在这里。</span></div> : <>
          <aside className="ai-request-log-list" aria-label="请求记录">{rows.map(row => {
            const api = row.entry;
            const rowAccount = accountFor(api);
            const web = Boolean(webConversationRequest(api));
            const endLabel = api.status === "stopped" ? "终止" : aiRequestNotSent(api) ? "结束" : api.status === "uncertain" ? "查询结束" : api.status === "error" ? "失败" : "完成";
            const status = stoppingId === row.id ? { label: "正在终止…", tone: "pending" } : recovery.isRunning(api) ? { label: recovery.isImporting(api) ? "正在导入图片" : "恢复中", tone: "pending" } : { label: aiRequestLogStatus(api), tone: api.status };
            return <div key={row.id} className="ai-request-log-row" data-log-id={row.id}><button type="button" title={api.source} disabled={locked} aria-pressed={selected?.id === row.id} className={`ai-request-log-select${selected?.id === row.id ? " active" : ""}`} onClick={() => setSelectedId(row.id)}>
              <span className={`ai-request-status ${status.tone}`} /><div>
                <strong>{api.source}</strong>
                <small className="ai-request-provider" title={web ? `调用账号：${webAccountLabel(rowAccount)}` : undefined}>{`${api.projectName ? `${api.projectName} · ` : ''}${api.provider}${web ? ` · ${webAccountLabel(rowAccount)}` : ''} · ${api.model}`}</small>
                <small className="ai-request-record-status"><span className={status.tone}>{status.label}</span></small>
                <small className="ai-request-times" title={`开始 ${api.createdAtIso ?? api.createdAt} · ${endLabel} ${api.finishedAt ?? (api.status === "pending" ? "未完成" : "未记录")}`}><span>开始 {api.createdAtIso ? compactLogTime(api.createdAtIso, api.finishedAtIso) : api.createdAt}</span><span>· {endLabel} {api.finishedAtIso ? compactLogTime(api.finishedAtIso, api.createdAtIso) : api.finishedAt ?? (api.status === "pending" ? "未完成" : "未记录")}</span></small>
                <small className="ai-request-times"><span>{api.status === "pending" ? `已耗时 ${Math.max(0, Math.floor((nowTick - api.startedAtTick) / 1000))} 秒` : api.durationSeconds !== undefined ? `耗时 ${api.durationSeconds} 秒` : "耗时未记录"}</span></small>
              </div>
            </button><button type="button" className="ai-request-log-stop" aria-label={`终止任务：${api.source}`} title={stoppingId === row.id ? "正在终止…" : rowBusy(row) ? "终止任务（保留记录）" : "任务已结束"} disabled={deleting || stoppingId !== null || recovery.isImporting(api) || !rowBusy(row) || !onStopApi} onClick={() => void stopRow(row)}><svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2" /></svg></button><button type="button" className="ai-request-log-delete" aria-label={`${deleteLabel(row)}：${api.source}`} title={deleteLabel(row)} disabled={deleting || stoppingId !== null || recovery.isImporting(api)} onClick={() => void deleteRow(row)}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M7 7l1 13h8l1-13M10 11v5M14 11v5" /></svg></button></div>;
          })}</aside>
          <div className="ai-request-log-detail"><fieldset className="ai-request-log-detail-content" disabled={deleting || stoppingId !== null}>{entry && <>
            <div className="ai-request-log-meta"><div><span>来源</span><strong>{entry.source}</strong></div><div><span>供应商 / 模型</span><strong>{entry.provider} · {entry.model}</strong></div><div><span>接口</span><strong>{entry.command}</strong></div><div><span>状态</span><strong className={entry.status} title={aiRequestLogStatus(entry)}>{stoppingId === entry.id ? "正在终止…" : aiRequestLogStatus(entry)}</strong></div></div>
            <div className="ai-request-log-url"><span>服务地址 · API Key 已隐藏</span><code>{entry.baseUrl}</code></div>
            {webConversationRequest(entry) && <div className="ai-request-log-account" aria-label="调用账号"><span>调用账号</span><strong>{webAccountLabel(account)}</strong>{accountAttempts.length > 0 && <details><summary>账号尝试 / 切换：{accountRoute}</summary>{accountAttempts.map((attempt, index) => <p key={`${attempt.accountId}-${index}`}>{attempt.accountName || "未记录名称"}：{attempt.reason}{attempt.sentAt && ` · ${attempt.sentAt}`}</p>)}</details>}</div>}
            {entry.progress && <p role="status" className="web-video-status">{entry.progress}</p>}
            {recoveringEntry && <p role="status" className="web-video-status">{recovery.isImporting(entry) ? "正在导入图片，可切换记录或关闭窗口，导入会继续执行。" : "正在后台恢复，可切换记录或关闭窗口，任务会继续执行。"}</p>}
            {recovery.errorFor(entry) && <p role="status" className="web-video-status">{recovery.errorFor(entry)}</p>}
            {completedWebGeneration && onRecoverVideoTask && <button type="button" className="outline-action" disabled={locked || recoveringEntry} onClick={() => void recoverEntry(entry, "读取回复失败")}>查看生成原回复</button>}
            {chapterRecovery && onReviewChapterReply && <div className="web-video-actions"><button type="button" className="outline-action" disabled={locked || recoveringEntry} onClick={() => void recovery.recover(entry, () => onReviewChapterReply(entry), "读取章节回复失败").catch(() => {})}>查看原回复</button></div>}
            {entry.error && <div className={`ai-request-log-error${entry.status === "uncertain" || entry.manualImageImport ? " uncertain" : ""}`}><p>{entry.manualImageImport && "原自动任务记录："}{entry.error}</p>{entry.status === "uncertain" && <p>{stopRequested ? "本地已停 · 网页待核对。可删除本地记录；网页端可能仍在生成，请打开原对话核对。" : chatRequestId ? "网页可能仍在回复，请继续读取原回复；不会重复发送消息。" : "网页可能已生成图片，请继续查询原任务；不会重新提交生成。"}</p>}{!entry.manualImageImport && recoverTaskId && onRecoverVideoTask && <button type="button" className="outline-action" disabled={locked || recoveringEntry} onClick={() => void recoverEntry(entry, "继续任务失败")}>{aiRequestNotSent(entry) ? "重试原任务" : chatRequestId ? "继续读取原回复" : "继续查询并下载任务"} {recoverTaskId}</button>}</div>}
            {webConversationRequest(entry) && <div className="ai-request-log-sync web-video-actions"><WebConversationButton key={entry.id} entry={entry} /></div>}
            {entry.manualImageImport && <p role="status" className="web-video-status">已手动导入 · {entry.manualImageImport.assetIds.length} 张，图片已保存到项目。</p>}
            {entry.references?.length ? <details key={`references:${entry.id}`} className="ai-request-log-references"><summary>参考图：{entry.references.length} 张</summary><div className="ai-request-log-reference-list" aria-label="发送的参考图顺序">{entry.references.map(reference => <div key={reference.number}><strong>图{reference.number}：{reference.name}</strong>{reference.path && <span>{reference.path}</span>}</div>)}</div></details> : null}
            {promptText !== undefined && <section aria-label="实际发送的提示词"><div className="ai-request-log-json-heading"><div><strong>{generation ? "实际发送内容" : "提示词"}</strong><span>{promptText.length.toLocaleString("zh-CN")} 字符</span></div><button type="button" className="outline-action" onClick={() => void copyContent("prompt")}>{copied === "prompt" ? "已复制提示词" : "复制提示词"}</button></div><pre className="ai-request-log-json ai-request-log-prompt">{promptText}</pre></section>}
            {generation && localSnapshot !== undefined && <section className="ai-request-log-snapshot" aria-label="本地校验快照"><div className="ai-request-log-json-heading"><strong>本地校验快照</strong><span>仅保存在本地 · 不发送给模型</span></div><details key={`snapshot:${entry.id}`} className="ai-request-log-raw"><summary>查看校验快照</summary><pre className="ai-request-log-json">{snapshotText}</pre></details></section>}
            {entry.response !== undefined && <details key={`response:${entry.id}`} className="ai-request-log-raw"><summary>AI 原始回复</summary><pre className="ai-request-log-json">{entry.response}</pre></details>}
            <details key={entry.id} className="ai-request-log-raw" open={promptText === undefined ? true : undefined}><summary>原始 JSON</summary><div className="ai-request-log-json-heading"><strong>实际发送内容</strong><span>{requestText.length.toLocaleString("zh-CN")} 字符</span><button type="button" className="outline-action" onClick={() => void copyContent("request")}>{copied === "request" ? "已复制 JSON" : "复制 JSON"}</button></div><pre className="ai-request-log-json">{requestText}</pre></details>
          </>}</fieldset></div>
        </>}
      </div>
    </section>
  </div>;
}
