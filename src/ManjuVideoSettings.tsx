import { useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { MANJU_DEFAULT_NAME, manjuDurationOptions, manjuPrice, selectedManjuModel, type ManjuModel, type ManjuService } from "./manjuVideo";

export function ManjuVideoSettings({ service, onChange }: { service: ManjuService; onChange: (changes: { model?: string; manjuModels?: ManjuModel[] }) => void }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const current = useRef(service); current.current = service;
  const selected = selectedManjuModel(service);
  const refresh = async (wallet: boolean) => {
    setBusy(true); setMessage("");
    const snapshot = service;
    try {
      const result = await invoke<{ models: ManjuModel[]; wallet?: { available: number; frozen: number } }>("manju_catalog", {
        config: { baseUrl: service.baseUrl, apiKey: service.apiKey, model: service.model }, includeWallet: wallet,
      });
      if (current.current.baseUrl !== snapshot.baseUrl || current.current.apiKey !== snapshot.apiKey) return;
      onChange({ manjuModels: result.models });
      const found = result.models.some(model => [model.id, model.model_id, model.model].includes(current.current.model));
      setMessage(`${wallet ? "连接成功 · " : ""}已获取 ${result.models.length} 个视频模型${result.wallet ? ` · 可用余额 ¥${result.wallet.available} · 冻结 ¥${result.wallet.frozen}` : ""}${found ? "" : "。当前模型已下架或不可用，请重新选择。"}`);
    } catch (error) { if (current.current.baseUrl === snapshot.baseUrl && current.current.apiKey === snapshot.apiKey) setMessage(String(error)); }
    finally { setBusy(false); }
  };
  return <>
    <select className="ai-setting-input" aria-label="漫剧创作模型" value={service.model} disabled={busy} onChange={event => onChange({ model: event.target.value })}>
      {!selected && <option value={service.model}>{service.model === "mj-video-seedance-2-0-720p-r01" ? MANJU_DEFAULT_NAME : service.model}（待刷新确认）</option>}
      {(service.manjuModels ?? []).map(model => <option key={model.id} value={model.model_id || model.model || model.id}>{model.name} · {manjuPrice(model)}</option>)}
    </select>
    <div className="ai-connection-row"><button type="button" className="outline-action" disabled={busy} onClick={() => void refresh(false)}>{busy ? "读取中…" : "刷新模型"}</button><button type="button" className="outline-action" disabled={busy} onClick={() => void refresh(true)}>测试连接与余额</button></div>
    {message && <p className="settings-help" role="status">{message}</p>}
    {selected && <p className="settings-help">{manjuPrice(selected)} · {selected.resolution} · {manjuDurationOptions(selected).join(" / ")} 秒 · 最多 {selected.capabilities.image_reference ? Math.min(selected.capabilities.max_images, selected.capabilities.max_total_references) : 0} 张参考图<br />{selected.description}</p>}
    <p className="settings-help">连接测试和刷新模型不创建视频任务。参考图直接提交，无需额外上传服务；首版支持文字和图片参考。报价变化时需确认后生成。</p>
  </>;
}
