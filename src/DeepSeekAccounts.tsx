import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

type Account = { id: string; name: string; enabled: boolean; loginVerified: boolean; identity?: string; browserOpen?: boolean; browserVisible?: boolean; runtimeStatus?: string; deleted?: boolean };
type Settings = { accounts: Account[] };

export function DeepSeekAccounts() {
  const [settings, setSettings] = useState<Settings>({ accounts: [] });
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const running = useRef(false);
  const revision = useRef(0);
  useEffect(() => {
    let disposed = false, polling = false;
    const refresh = async () => {
      if (running.current || polling) return;
      polling = true; const version = revision.current;
      try { const next = await invoke<Settings>("get_deepseek_accounts"); if (!disposed && !running.current && version === revision.current) setSettings(next); }
      catch (error) { if (!disposed) setMessage(String(error)); }
      finally { polling = false; }
    };
    void refresh(); const timer = window.setInterval(() => void refresh(), 3000);
    return () => { disposed = true; window.clearInterval(timer); };
  }, []);
  const run = async (action: () => Promise<void>) => {
    if (running.current) return;
    revision.current += 1;
    running.current = true; setBusy(true); setMessage("");
    try { await action(); } catch (error) { setMessage(String(error)); }
    finally { running.current = false; setBusy(false); }
  };
  const update = async (accounts: Account[]) => setSettings(await invoke<Settings>("save_deepseek_accounts", { settings: { accounts } }));
  return <section className="deepseek-accounts" aria-label="DeepSeek 网页版账号">
    <h4>账号与独立浏览器</h4>
    <p className="settings-help">每个账号使用独立的浏览器和登录资料，与日常浏览器分开。首次请手动登录并检查登录状态，再启用账号。每个软件对话固定关联原账号和网页会话，同一账号同时执行一个请求。</p>
    <div className="deepseek-account-list">{settings.accounts.filter(account => !account.deleted).map(account => <div className="deepseek-account-row" key={account.id}>
      <label><input type="checkbox" disabled={busy || !account.loginVerified} checked={account.enabled} onChange={event => void run(() => update(settings.accounts.map(item => item.id === account.id ? { ...item, enabled: event.target.checked } : item)))} />{account.name}</label>
      <span>{account.identity ? `绑定账号：${account.identity} · ` : ""}{account.loginVerified ? "登录已核验" : "待登录核验"} · {account.browserOpen ? account.browserVisible ? "窗口已打开" : "后台运行" : "浏览器未运行"} · {account.runtimeStatus ?? "空闲"}</span>
      <div className="web-video-actions">
        <button type="button" disabled={busy} onClick={() => void run(async () => { await invoke("open_deepseek_web", { accountId: account.id }); setMessage(`已打开“${account.name}”的专用浏览器，请登录后检查登录状态。`); })}>打开 / 登录</button>
        <button type="button" disabled={busy} onClick={() => void run(async () => { setSettings(await invoke<Settings>("check_deepseek_account", { accountId: account.id })); setMessage("登录已核验，请启用账号后在右侧选择 DeepSeek 网页版。"); })}>检查登录</button>
      </div>
      <button type="button" className="deepseek-account-delete" disabled={busy} aria-label={`删除账号 ${account.name}`} onClick={() => { if (window.confirm(`移除账号“${account.name}”？历史会话、任务与登录资料会保留。`)) void run(() => update(settings.accounts.map(item => item.id === account.id ? { ...item, deleted: true, enabled: false } : item))); }}>×</button>
    </div>)}</div>
    <div className="deepseek-account-add"><input className="ai-setting-input" value={name} disabled={busy} onChange={event => setName(event.target.value)} placeholder="账号名称" aria-label="DeepSeek 账号名称" maxLength={50} /><button type="button" disabled={busy || !name.trim() || settings.accounts.filter(item => !item.deleted).length >= 20} onClick={() => void run(async () => { await update([...settings.accounts, { id: crypto.randomUUID(), name: name.trim(), enabled: false, loginVerified: false }]); setName(""); setMessage("账号已添加，请打开专用浏览器登录，再检查登录并启用。"); })}>添加账号</button></div>
    <p className="settings-help">账号配置立即保存在本机。关闭浏览器窗口后继续后台运行；登录验证需要你在网页中完成，无需填写密码、Cookies 或 API Key。</p>
    {message && <p role="status" className="web-video-status">{message}</p>}
  </section>;
}
