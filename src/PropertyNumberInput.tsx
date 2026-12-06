import { useEffect, useState } from "react";

type PropertyNumberInputProps = {
  value: number;
  label: string;
  inputLabel?: string;
  prefix?: string;
  suffix?: string;
  min?: number;
  max?: number;
  step?: number;
  integerOnly?: boolean;
  mixed?: boolean;
  disabled: boolean;
  className?: string;
  onChange: (value: number) => void;
  onEditStart: () => void;
  onEditEnd: () => void;
};

export function PropertyNumberInput({ value, label, inputLabel = label, prefix, suffix, min, max, step = 1, integerOnly = false, mixed = false, disabled, className = "", onChange, onEditStart, onEditEnd }: PropertyNumberInputProps) {
  const [draft, setDraft] = useState(String(value));
  const [editing, setEditing] = useState(false);
  useEffect(() => { if (!editing) setDraft(mixed ? "" : String(value)); }, [value, editing, mixed]);

  const clampValue = (next: number) => Math.max(min ?? -Infinity, Math.min(max ?? Infinity, integerOnly ? Math.round(next) : next));
  const stepValue = (direction: number) => {
    onEditStart();
    onChange(clampValue(Number((value + direction * step).toFixed(4))));
    onEditEnd();
  };

  return <div className={`edit-scale-value ${className}${disabled ? " disabled" : ""}`} role="group" aria-label={`${inputLabel}调整`}>
    {prefix && <span className="edit-number-prefix" aria-hidden="true">{prefix}</span>}
    <input type="number" min={min} max={max} step={step} aria-label={inputLabel} disabled={disabled} value={draft} placeholder={mixed ? "多个值" : undefined}
      onFocus={() => { setEditing(true); if (mixed) setDraft(""); onEditStart(); }}
      onChange={(event) => {
        setDraft(event.currentTarget.value);
        const raw = event.currentTarget.valueAsNumber;
        const next = integerOnly ? Math.round(raw) : raw;
        if (integerOnly && Number.isFinite(raw) && raw !== next) setDraft(String(next));
        if (Number.isFinite(next) && (min === undefined || next >= min) && (max === undefined || next <= max)) onChange(next);
      }}
      onBlur={(event) => {
        const next = event.currentTarget.valueAsNumber;
        if (Number.isFinite(next)) onChange(clampValue(next));
        setEditing(false);
        onEditEnd();
      }}
      onKeyDown={(event) => {
        if (integerOnly && !event.ctrlKey && !event.metaKey && [".", ",", "e", "E"].includes(event.key)) event.preventDefault();
        if (event.key === "Enter") event.currentTarget.blur();
      }}
    />{suffix && <span aria-hidden="true">{suffix}</span>}<div className="edit-scale-steppers">
      <button type="button" aria-label={`增加${label} ${step}${suffix ?? ""}`} title={`增加 ${step}${suffix ?? ""}`} disabled={disabled || max !== undefined && value >= max} onClick={() => stepValue(1)}><svg width="10" height="6" viewBox="0 0 10 6" fill="none" aria-hidden="true"><path d="M2 4.5 5 1.5 8 4.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg></button>
      <button type="button" aria-label={`减少${label} ${step}${suffix ?? ""}`} title={`减少 ${step}${suffix ?? ""}`} disabled={disabled || min !== undefined && value <= min} onClick={() => stepValue(-1)}><svg width="10" height="6" viewBox="0 0 10 6" fill="none" aria-hidden="true"><path d="M2 1.5 5 4.5 8 1.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg></button>
    </div>
  </div>;
}
