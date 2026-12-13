/** A checkbox row: the box before its text, with the help under it. */
export function CheckField({ label, help, on, onChange, testid }: { label: string; help?: string; on: boolean; onChange(v: boolean): void; testid?: string }) {
  return (
    <div className="field">
      <Toggle on={on} onChange={onChange} label={label} testid={testid} />
      {help && <span className="field-help dim">{help}</span>}
    </div>
  );
}

export function Toggle({ on, onChange, label, disabled, testid }: { on: boolean; onChange(v: boolean): void; label: string; disabled?: boolean; testid?: string }) {
  return (
    <label className="toggle">
      <input type="checkbox" checked={on} disabled={disabled} onChange={(e) => onChange(e.target.checked)} data-testid={testid} />
      <span>{label}</span>
    </label>
  );
}
