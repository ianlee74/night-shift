import { useEffect, useMemo, useState } from "react";
import { Err } from "../../components";
import { useCall } from "../../lib";
import { type Project, type Preview, CONFIG, short } from "./project-model";

/** What a step in the project starts with. */

export function StepPreview(props: { p: Project; repo?: string; dirty: boolean }) {
  const v = useCall<Preview>("project.preview", { id: props.p.id, ...(props.repo ? { repo: props.repo } : {}) }, CONFIG);
  const lines = useMemo(() => {
    const d = v.data;
    if (!d) return [] as [string, string][];
    const out: [string, string][] = [["cwd", d.cwd]];
    if (d.branch) out.push(["branch", d.branch]);
    out.push(["setup", d.setup ?? "none"]);
    d.write.forEach((x, i) => out.push([i ? "" : "write", x]));
    d.read.forEach((x, i) => out.push([i ? "" : "read", x]));
    out.push(["env", d.env.length ? d.env.join("  ") : "none"]);
    out.push(["shell", d.shell.length ? d.shell.join("  ") : "the step's defaults"]);
    if (d.repo) out.push(["may", `${d.may.join(", ")} · never push the base branch`]);
    return out;
  }, [v.data]);
  const [shown, setShown] = useState(true);
  useEffect(() => setShown(true), [props.repo]);
  if (!v.data) return <Err error={v.error} />;
  return (
    <div className="pj-preview">
      <div className="row">
        <h3 className="pj-sub">What a step {v.data?.repo ? `on ${short(v.data.repo)} ` : ""}starts with</h3>
        <span className="grow" />
        <button className="link small" onClick={() => setShown(!shown)} aria-expanded={shown}>
          {shown ? "Hide" : "Show"}
        </button>
      </div>
      {shown && (
        <>
          <dl className="pj-term pj-term-grid" data-testid="project-preview">
            {lines.map(([k, val], i) => (
              <div key={i}>
                <dt>{k}</dt>
                <dd>{val}</dd>
              </div>
            ))}
          </dl>
          <span className="small dim">
            {props.dirty ? "Shows the saved settings: save to see your changes here. " : ""}Agents can read files outside these folders; they change files only where it says write.
          </span>
        </>
      )}
    </div>
  );
}
