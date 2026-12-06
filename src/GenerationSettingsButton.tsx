import { forwardRef, type ButtonHTMLAttributes } from "react";

type GenerationSettingsButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children" | "className" | "style" | "type" | "aria-haspopup"> & {
  summary: string;
  kind: "music" | "image" | "video";
};

export const GenerationSettingsButton = forwardRef<HTMLButtonElement, GenerationSettingsButtonProps>(
  function GenerationSettingsButton({ summary, kind, ...props }, ref) {
    return <button {...props} ref={ref} type="button" className="ai-generation-settings-trigger" data-settings-kind={kind} aria-haspopup="dialog">
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.88l.06.06-2.1 2.1-.06-.06a1.7 1.7 0 0 0-1.88-.34 1.7 1.7 0 0 0-1.03 1.56V20.3h-3v-.1A1.7 1.7 0 0 0 10.7 18.64a1.7 1.7 0 0 0-1.88.34l-.06.06-2.1-2.1.06-.06A1.7 1.7 0 0 0 7.06 15a1.7 1.7 0 0 0-1.56-1.03h-.1v-3h.1A1.7 1.7 0 0 0 7.06 9.94a1.7 1.7 0 0 0-.34-1.88l-.06-.06 2.1-2.1.06.06a1.7 1.7 0 0 0 1.88.34A1.7 1.7 0 0 0 11.73 4.74v-.1h3v.1a1.7 1.7 0 0 0 1.03 1.56 1.7 1.7 0 0 0 1.88-.34l.06-.06 2.1 2.1-.06.06a1.7 1.7 0 0 0-.34 1.88 1.7 1.7 0 0 0 1.56 1.03h.1v3h-.1A1.7 1.7 0 0 0 19.4 15Z" /></svg>
      <span>{summary}</span><svg className="ai-generation-settings-chevron" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="4.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m4.6 8 7.4 8 7.4-8" /></svg>
    </button>;
  },
);
