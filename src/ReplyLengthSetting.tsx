import { useEffect, useState } from "react";

export const DEFAULT_REPLY_TOKENS = 4096;
const MIN_REPLY_TOKENS = 64;
const MAX_REPLY_TOKENS = 16384;

export function normalizeReplyTokens(value?: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.min(MAX_REPLY_TOKENS, Math.max(MIN_REPLY_TOKENS, Math.trunc(value)))
    : DEFAULT_REPLY_TOKENS;
}

export function languageRequestConfig(config: Record<string, unknown>, service: { localUnified?: boolean; maxTokens?: number; structuredOutput?: "auto" | "prompt" | "json_object" | "json_schema" }) {
  const { maxTokens: _previousMaxTokens, ...base } = config;
  return { ...base, structuredOutput: service.structuredOutput ?? "auto", localUnified: Boolean(service.localUnified), ...(service.localUnified ? { maxTokens: normalizeReplyTokens(service.maxTokens) } : {}) };
}

export function ReplyLengthSetting({ value, onChange }: { value?: number; onChange: (value: number) => void }) {
  const tokens = normalizeReplyTokens(value);
  const [draft, setDraft] = useState(String(tokens));
  useEffect(() => setDraft(String(tokens)), [tokens]);
  const commit = (value: number) => {
    const next = normalizeReplyTokens(value);
    setDraft(String(next));
    onChange(next);
  };
  return <div className="ai-reply-length">
    <div className="ai-reply-length-heading">
      <label className="field-label" htmlFor="agent-max-reply-tokens">最大回复长度（tokens）</label>
      <div className="ai-reply-length-value">
        <input id="agent-max-reply-tokens" className="ai-setting-input" type="number" min={MIN_REPLY_TOKENS} max={MAX_REPLY_TOKENS} step={1} value={draft} aria-describedby="agent-max-reply-help" onChange={event => {
          setDraft(event.target.value);
          const next = event.target.valueAsNumber;
          if (Number.isInteger(next) && next >= MIN_REPLY_TOKENS && next <= MAX_REPLY_TOKENS) onChange(next);
        }} onBlur={() => commit(Number(draft))} />
        <button type="button" className="outline-action" title="恢复为 4096 tokens" aria-label="恢复默认回复长度" onClick={() => commit(DEFAULT_REPLY_TOKENS)}>重置</button>
      </div>
    </div>
    <div className="ai-reply-length-slider"><span>64</span><input type="range" min={MIN_REPLY_TOKENS} max={MAX_REPLY_TOKENS} step={1} value={tokens} aria-label="调整最大回复长度" onChange={event => commit(event.target.valueAsNumber)} /><span>16384</span></div>
    <p id="agent-max-reply-help">默认 4096，用于本地 Qwen3.8 的对话和文字生成。tokens 是模型计量单位，不等同于中文字数；实际回复可能受上下文剩余空间限制。</p>
  </div>;
}
