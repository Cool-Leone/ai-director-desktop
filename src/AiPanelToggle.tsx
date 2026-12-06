type AiPanelToggleProps = {
  collapsed: boolean;
  busy: boolean;
  onClick: () => void;
};

export function AiPanelToggle({ collapsed, busy, onClick }: AiPanelToggleProps) {
  const label = collapsed ? "展开 AI 助手" : "收起 AI 助手";
  return (
    <button
      type="button"
      className={`ai-brand-icon ai-panel-toggle${busy ? " is-busy" : ""}`}
      aria-label={label}
      title={busy ? `${label} · 正在生成` : label}
      aria-expanded={!collapsed}
      onClick={onClick}
    >
      <span className="ai-spark-track" aria-hidden="true" />
      <span className="ai-spark-star" aria-hidden="true">✦</span>
    </button>
  );
}
