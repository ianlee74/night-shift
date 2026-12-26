import { useState } from "react";
import type { Workspace } from "../../../shared/workspace";

/** The shell commands the project's agents may run. */

export function Shell(props: { ws: Workspace; set(w: Partial<Workspace>): void }) {
  const [text, setText] = useState("");
  return (
    <div className="pj-panel">
      <div>
        <span className="mono small dim">Claude Code Bash rules</span>
        <h2 className="pj-panel-title">Shell commands</h2>
        <span className="small dim">Agents may run these as well as the step's defaults. A step with its own tools list gets only its own. They run as you, with your access to this PC.</span>
      </div>
      <ul className="set-rows">
        {props.ws.shell.map((s) => (
          <li key={s}>
            <span className="mono grow">{s}</span>
            <button className="link" aria-label={`Remove ${s}`} onClick={() => props.set({ shell: props.ws.shell.filter((x) => x !== s) })}>
              Remove
            </button>
          </li>
        ))}
        {!props.ws.shell.length && <li className="dim small">None.</li>}
      </ul>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          const v = text.trim().replace(/^Bash\((.*)\)$/, "$1");
          if (v && !props.ws.shell.includes(v)) props.set({ shell: [...props.ws.shell, v] });
          setText("");
        }}
      >
        <input className="mono grow" aria-label="Shell command" placeholder="npm test:*" value={text} onChange={(e) => setText(e.target.value)} />
        <button>Add</button>
      </form>
    </div>
  );
}
