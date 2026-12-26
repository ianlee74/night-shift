import { useState } from "react";
import { shownText, type Read } from "./raw-text";

/** A text box for a value with a written form. What's typed stays as typed until you leave the box: a comma or a half-typed number isn't tidied away under the caret. */
export function RawInput<T>({ value, read, write, onChange, ...rest }: { value: T; read(t: string): Read<T>; write(v: T): string; onChange(v: T): void; className?: string; placeholder?: string; "aria-label"?: string; "data-testid"?: string }) {
  const [typed, setTyped] = useState<string | null>(null);
  const text = shownText(typed, value, read, write);
  const problem = read(text).problem;
  return (
    <>
      <input
        {...rest}
        value={text}
        aria-invalid={!!problem || undefined}
        onChange={(e) => {
          setTyped(e.target.value);
          onChange(read(e.target.value).value);
        }}
        onBlur={() => !problem && setTyped(null)}
      />
      {problem && (
        <span className="bad small" role="alert">
          {problem}
        </span>
      )}
    </>
  );
}
