import { PropertyNumberInput } from "./PropertyNumberInput";

type ClipScaleInputProps = {
  value: number;
  label: string;
  disabled: boolean;
  onChange: (value: number) => void;
  onEditStart: () => void;
  onEditEnd: () => void;
};

export function ClipScaleInput({ value, label, disabled, onChange, onEditStart, onEditEnd }: ClipScaleInputProps) {
  return <PropertyNumberInput value={value} label={label} inputLabel={`${label}百分比`} suffix="%" min={25} max={400} disabled={disabled} onChange={onChange} onEditStart={onEditStart} onEditEnd={onEditEnd} />;
}
