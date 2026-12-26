import { memo, useEffect, useMemo, useState } from "react";
import { cls, when } from "../lib";
import { Markdown } from "../Markdown";
import { tidyAnswer } from "../../shared/markdown";
import { REPORT_REPO, type ReportContext } from "../../shared/report";
import type { ProjectChoice } from "../pages/pipeline/parts";
import { COMMANDS } from "./slash";
import { diffMarks } from "../pages/pipeline/diagram-model";
import { errorMarks, PipelineDiagram } from "./PipelineDiagram";
import { SKETCH_LANG, sketchBlock } from "./PipelineSketch";
import { ResearchSummary } from "./ResearchSummary";
import { type Answer, fixAction, type Action, type Entry } from "./entries";
import { ReportCard } from "./ReportCard";
import { DraftCard } from "./DraftCard";
import { Result, Raw } from "./Result";

/** One entry of the conversation. */

/** Fenced blocks the Assistant draws itself: a pipeline sketch becomes a diagram. */
const BLOCKS = { [SKETCH_LANG]: sketchBlock };

function Actions({ actions, onAction }: { actions?: Action[]; onAction(a: Action): void }) {
  if (!actions?.length) return null;
  return (
    <div className="row as-actions">
      {actions.map((a, i) => (
        <button key={i} className="small" title={a.title} onClick={() => onAction(a)}>
          {a.label}
        </button>
      ))}
    </div>
  );
}

const FREE = <div className="as-meta as-free">command · no AI · free</div>;

/** What an entry's buttons do. */
export interface EntryHandlers {
  onReportPatch(id: number, patch: Partial<Extract<Entry, { kind: "report-draft" }>>): void;
  onTakeShot(): void;
  onReportFiled(id: number, filed: NonNullable<Extract<Entry, { kind: "report-draft" }>["filed"]>): void;
  onDraft(what: "check" | "import", d: Extract<Entry, { kind: "draft" }>, into?: ProjectChoice): void;
  onAction(a: Action): void;
  onType(text: string): void;
  onProviders(): void;
  onCalls(): void;
  onWork(id: number): void;
  onFolder(): void;
}

/** Drawn again only when its own entry changes, so its handlers must stay the same between renders. */
export const EntryView = memo(function EntryView({
  e,
  doing,
  busy,
  projectName,
  shot,
  details,
  onReportPatch,
  onTakeShot,
  onReportFiled,
  onDraft,
  onAction,
  onType,
  onProviders,
  onCalls,
  onWork,
  onFolder,
}: EntryHandlers & {
  /** The screenshot the open report started with. */
  shot?: string;
  /** What the report may say about where the owner is. */
  details: ReportContext;
  e: Entry;
  /** What the designer is doing now, for its thinking line. */
  doing: string | null;
  /** An answer is on its way, or a draft card's button is running: the draft card's buttons wait. */
  busy: boolean;
  /** The project being looked at, where an import goes (null for all projects). */
  projectName: string | null;
}) {
  switch (e.kind) {
    case "you":
      return (
        <div className={cls("as-you", !e.text.startsWith("/") && "as-you-md")} data-testid="assistant-you">
          {e.text.startsWith("/") ? <span className="mono">{e.text}</span> : <Markdown className="as-md" text={e.text} breaks />}
        </div>
      );
    case "note":
      return (
        <div className="as-entry" data-testid="assistant-note">
          {e.ai ? <div className="as-meta">AI · no answer · AI calls shows anything that was recorded</div> : FREE}
          <div className={cls("as-wrap", e.tone === "bad" && "bad", e.tone === "ok" && "ok-text")} role={e.tone === "bad" ? "alert" : undefined}>
            {e.text}
          </div>
          <Actions actions={e.actions} onAction={onAction} />
        </div>
      );
    case "result":
      return (
        <div className="as-entry" data-testid="assistant-result">
          {FREE}
          <div className="small dim as-wrap">{e.title}</div>
          <Result value={e.value} columns={e.columns} />
          <Actions actions={e.actions} onAction={onAction} />
        </div>
      );
    case "work":
      return (
        <div className="as-entry" data-testid="assistant-result">
          {FREE}
          <div className="small dim">{e.title}</div>
          {e.items.length > 0 && (
            <div className="as-scroll">
              <table className="list as-table">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Title</th>
                    <th>Pipeline</th>
                    <th>Stage</th>
                    <th>Updated</th>
                  </tr>
                </thead>
                <tbody>
                  {e.items.map((w) => (
                    <tr key={w.id}>
                      <td className="mono">
                        <button className="link" onClick={() => onWork(w.id)} title="Open this item in Work">
                          #{w.id}
                        </button>
                      </td>
                      <td title={w.reason ?? undefined}>{w.title}</td>
                      <td className="dim">{w.pipeline}</td>
                      <td>
                        <span className={cls("badge", w.stage === "failed" && "bad", w.stage === "needs_you" && "amber", w.stage === "done" && "ok")}>{w.stage.replace("_", " ")}</span>
                        {w.running && <span className="small dim"> running</span>}
                      </td>
                      <td className="dim small">{w.updatedAt ? when(w.updatedAt) : ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <Raw value={e.items} />
          <Actions actions={e.actions} onAction={onAction} />
        </div>
      );
    case "help":
      return (
        <div className="as-entry" data-testid="assistant-help">
          {FREE}
          {e.one ? (
            <div className="as-card">
              <div className="mono">{e.one.usage}</div>
              <div>{e.one.summary}</div>
              {e.one.detail && <div className="small dim">{e.one.detail}</div>}
              {e.one.ai && <div className="small dim">It uses AI only when you run it.</div>}
            </div>
          ) : (
            <div className="as-card as-help">
              {(["Go to", "Look", "Do", "Assistant"] as const).map((g) => (
                <HelpGroup key={g} title={`${g} · no AI`} rows={COMMANDS.filter((c) => c.group === g)} onType={onType} />
              ))}
              <HelpGroup title="Skills · use AI when you run them" rows={e.skills.filter((s) => s.source === "built-in")} onType={onType} />
              {e.skills.some((s) => s.source === "yours") && <HelpGroup title="Your skills · use AI" rows={e.skills.filter((s) => s.source === "yours")} onType={onType} />}
              <div className="small dim">
                Anything else you type is a question for the AI (one AI call); Ctrl+Enter sends it. <span className="mono">/help &lt;name&gt;</span> explains one command.
              </div>
            </div>
          )}
        </div>
      );
    case "skills":
      return (
        <div className="as-entry" data-testid="assistant-skills">
          {FREE}
          <div className="as-card as-help">
            <HelpGroup title="Built-in skills" rows={e.list.skills.filter((s) => s.source === "built-in")} onType={onType} />
            <HelpGroup title="Your skills" rows={e.list.skills.filter((s) => s.source === "yours")} onType={onType} empty="None yet." />
            {e.list.skills
              .filter((s) => s.problem)
              .map((s) => (
                <div key={s.name} className="small bad as-wrap">
                  /{s.name} can't run: {s.problem}
                </div>
              ))}
            {e.list.skills
              .filter((s) => COMMANDS.some((c) => c.name === s.name))
              .map((s) => (
                <div key={s.name} className="small bad as-wrap">
                  /{s.name} is already a command, so your skill of that name can't be typed. Give it another name.
                </div>
              ))}
            {e.list.problems.map((p) => (
              <div key={p.file} className="small bad as-wrap">
                <span className="mono">{p.file}</span> isn't a skill: {p.error}.
              </div>
            ))}
            <div className="small dim as-wrap">
              A skill of yours is a folder in <span className="mono">{e.list.folder}</span> holding a <span className="mono">SKILL.md</span>, the standard skill format, so the same folder also works in Claude Code or Codex: front matter with <span className="mono">name</span> and <span className="mono">description</span>, then the instructions. Optionally, <span className="mono">metadata.night-shift-data</span> lists read commands whose results go with the question (with <span className="mono">name=value</span> arguments). Here it runs as{" "}
              <span className="mono">/name [question]</span>, makes one AI call, and can change nothing.
            </div>
            <pre className="code as-code">{SKILL_EXAMPLE}</pre>
            <div className="row">
              <button data-testid="assistant-open-skills" onClick={onFolder}>
                Open the skills folder
              </button>
            </div>
          </div>
        </div>
      );
    case "research":
      return <ResearchSummary info={e.info} onWork={onWork} />;
    case "no-provider":
      return (
        <div className="as-entry" data-testid="assistant-no-provider" role="alert">
          <div className="as-meta">not sent · nothing was asked</div>
          <div>No AI provider is set up, so there is nothing to ask. Slash commands work without one.</div>
          <div className="row as-actions">
            <button className="link" onClick={onProviders}>
              Settings → AI → Accounts & models
            </button>
          </div>
        </div>
      );
    case "thinking":
      return (
        <div className="as-entry dim small" role="status" data-testid="assistant-thinking">
          <span className="spinner" aria-hidden="true" /> {(e.design && doing) || e.label}… {e.design && <Elapsed />}
        </div>
      );
    case "design":
      return e.on ? (
        <div className="as-entry" data-testid="assistant-design">
          <div className="as-meta">designing a pipeline · each message is one AI call</div>
          <div className="as-card">
            <div>
              <b>Say what you want Night Shift to do</b>, e.g. "Watch issues labelled needs-docs in my repo and write the docs".
            </div>
            <div className="small dim">
              The designer asks about one topic at a time, then writes a draft pipeline file and checks it; the draft shows here with an Import button. It knows what was said earlier in this conversation. It uses your AI settings (Settings → AI, Most work), can't import anything or change settings by itself, and never needs a
              password or key: you set secrets after importing, so don't paste them here.
            </div>
          </div>
        </div>
      ) : (
        <div className="as-entry" data-testid="assistant-design-off">
          {FREE}
          <div className="small dim">Stopped designing. What you type now is a question for the Assistant.</div>
        </div>
      );
    case "designer":
      return (
        <div className="as-entry" data-testid="assistant-designer">
          <div className="as-meta">pipeline designer · AI</div>
          <Markdown className="as-answer as-md" text={tidyAnswer(e.text)} breaks blocks={BLOCKS} />
        </div>
      );
    case "report":
      return e.on ? (
        <div className="as-entry" data-testid="assistant-report">
          <div className="as-meta">reporting an issue · each message is one AI call</div>
          <div className="as-card">
            <div>
              <b>Say what went wrong, or what you'd like</b>, e.g. "The canvas freezes when I drag a trigger".
            </div>
            <div className="small dim">
              The AI asks for what's missing, a question or two at a time, and never files anything: when the report is ready you see exactly what will be posted to {REPORT_REPO} (a public repo) and click File issue. Don't paste secrets or private names here.
            </div>
            {e.shot ? <div className="small dim">A screenshot of this page was taken; you can leave it out before filing.</div> : null}
            {e.shotNote ? (
              <div className="small dim" data-testid="assistant-report-noshot">
                {e.shotNote}{" "}
                <button className="link small" onClick={onTakeShot}>
                  Take screenshot
                </button>
              </div>
            ) : null}
          </div>
        </div>
      ) : (
        <div className="as-entry" data-testid="assistant-report-off">
          {FREE}
          <div className="small dim">Stopped reporting. What you type now is a question for the Assistant.</div>
        </div>
      );
    case "reporter":
      return (
        <div className="as-entry" data-testid="assistant-reporter">
          <div className="as-meta">issue report · AI</div>
          <Markdown className="as-answer as-md" text={tidyAnswer(e.text)} breaks />
        </div>
      );
    case "report-draft":
      return <ReportCard e={e} shot={shot} details={details} busy={busy} onPatch={(p) => onReportPatch(e.id, p)} onFiled={(f) => onReportFiled(e.id, f)} />;
    case "draft":
      return <DraftCard e={e} busy={busy} projectName={projectName} onDraft={onDraft} />;
    case "ai": {
      const a = e.answer;
      return (
        <div className="as-entry" data-testid="assistant-answer">
          <Markdown className="as-answer as-md" text={tidyAnswer(a.text)} breaks blocks={BLOCKS} />
          {a.editing && a.changes?.length ? <ChangeOffers a={a} onAction={onAction} /> : null}
          {a.changesOff ? <div className="small dim as-wrap">No change could be offered: {a.changesOff}. Make the suggested edits by hand.</div> : null}
          {a.fixes?.length ? <Actions actions={a.fixes.map((f) => fixAction(f, a.item))} onAction={onAction} /> : null}
          {a.droppedFixes?.length ? <div className="small dim as-wrap">The AI also suggested fixes that don't apply to this item, so they aren't offered ({a.droppedFixes.join("; ")}).</div> : null}
          {a.dropped?.length ?<div className="small dim as-wrap">The AI also suggested a change that isn't a valid pipeline, so it isn't offered ({a.dropped.join("; ")}).</div> : null}
          <div className="small dim as-wrap">
            Sent with: <span className="mono">{[...a.attached.map((x) => `${x.cmd}${x.truncated ? " (cut short)" : ""}`), ...(a.reference ?? [])].join(", ") || "nothing"}</span> ·{" "}
            <button className="link small" onClick={onCalls}>
              AI calls
            </button>
          </div>
        </div>
      );
    }
  }
});

/** The changes the Assistant offers to the open pipeline: a diagram of the one in view (the hovered or focused button's), then the buttons. */
function ChangeOffers({ a, onAction }: { a: Answer; onAction(x: Action): void }) {
  const [shown, setShown] = useState(0);
  const changes = a.changes!;
  const cur = changes[Math.min(shown, changes.length - 1)]!;
  const view = useMemo(() => {
    const after = cur.config as { triggers?: any[]; steps?: any[]; edges?: any[] } | null;
    if (!after || typeof after !== "object") return null;
    const diff = a.editing?.config && typeof a.editing.config === "object" ? diffMarks(a.editing.config as any, after) : { marks: {}, removed: [] as string[] };
    const ids = [...(after.triggers ?? []), ...(after.steps ?? [])].map((x: any) => String(x.id));
    const marks = errorMarks(ids, cur.problems.filter((x) => x.level === "error").map((x) => x.message), { ...diff.marks });
    return { after, marks, removed: diff.removed };
  }, [cur, a.editing]);
  return (
    <div className="as-changes" data-testid="assistant-changes" role="group" aria-label="Changes the Assistant can make">
      {view ? <PipelineDiagram pipeline={view.after} title={`After: ${cur.label}`} marks={view.marks} removed={view.removed} testid="assistant-change-diagram" /> : null}
      <div className="row as-actions">
        {changes.map((c, i) => {
          const errors = c.problems.filter((x) => x.level === "error").length;
          return (
            <button
              key={i}
              className={cls("small", i === 0 && "primary")}
              data-testid="assistant-change"
              title={errors ? `It has ${errors} problem${errors === 1 ? "" : "s"} to fix after: ${c.problems.filter((x) => x.level === "error").map((x) => x.message).join(" ")}` : "Puts this change in the pipeline's editor. Nothing is saved until you click Save there."}
              onMouseEnter={() => setShown(i)}
              onFocus={() => setShown(i)}
              onClick={() => onAction({ label: c.label, change: { pipeline: a.editing!.pipeline, label: c.label, config: c.config, base: a.editing!.base } })}
            >
              {c.label}
              {errors ? ` (${errors} problem${errors === 1 ? "" : "s"})` : ""}
            </button>
          );
        })}
      </div>
      <div className="small dim">Puts the change in the editor, unsaved: Save keeps it, Discard drops it.</div>
    </div>
  );
}

/** Seconds since the reply started, so a long think doesn't look stuck. */
function Elapsed() {
  const [start] = useState(() => Date.now());
  const [now, setNow] = useState(start);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const s = Math.floor((now - start) / 1000);
  return s < 5 ? null : <span className="dim">({s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`})</span>;
}

const SKILL_EXAMPLE = `weekly-report/SKILL.md

---
name: weekly-report
description: A summary of the week for the team
metadata:
  night-shift-data: engine.summary; usage.summary; work.list stage=failed
---
Write a short summary of this week for the team: what was
done, what failed and why, and what it cost.`;

function HelpGroup({ title, rows, onType, empty }: { title: string; rows: { name: string; usage: string; summary: string }[]; onType(text: string): void; empty?: string }) {
  if (!rows.length && !empty) return null;
  return (
    <div className="as-group">
      <div className="cap">{title}</div>
      {rows.length === 0 && <div className="small dim">{empty}</div>}
      {rows.map((r) => (
        <button key={r.name} className="ghost as-help-row" title="Put it in the box" onClick={() => onType(`/${r.name}${/[<[]/.test(r.usage) ? " " : ""}`)}>
          <span className="mono">{r.usage}</span>
          <span className="small dim">{r.summary}</span>
        </button>
      ))}
    </div>
  );
}
