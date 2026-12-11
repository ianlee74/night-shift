import { useContext, useEffect, useRef, type ReactNode } from "react";
import { Field, SuggestInput, Suggestions, type Offer } from "../../components";
import { cls, useCall } from "../../lib";
import { SAMPLE_TEAMS, TEAM_LABEL, type SampleInfo, type SampleInput } from "../../../shared/samples";
import type { Workspace } from "../../../shared/workspace";
import { SlackChannels, useModules } from "../settings/shared";

/**
 * The wizard's "Start from a sample": the gallery (grouped by team, with what each needs) and, once
 * one is picked, its questions. The wizard owns the answers and the dry run that checks them.
 */

interface Conn {
  id: string;
  name: string;
  type: string;
  enabled?: boolean;
}
interface RepoChoices {
  connections: { connector: string; repos: { repo: string; path?: string }[] }[];
  known: Record<string, { path?: string }>;
}

/** Whether a question is answered well enough to go on (the host checks the answer itself). */
export const needsAnswer = (i: SampleInput) => !i.optional && i.default === undefined;

export function SamplePicker(props: {
  samples: SampleInfo[];
  picked: string;
  onPick(id: string): void;
  answers: Record<string, string>;
  setAnswer(id: string, value: string): void;
  errors: Record<string, string>;
  /** The project the pipeline goes in, when it exists: its boundary lists the repos. */
  workspace?: Workspace;
  /** Closes the wizard and opens Settings → Connectors. */
  onSetUp(): void;
}) {
  const { samples, picked, answers, errors } = props;
  const providers = useCall<unknown[]>("provider.list", {}, ["config.changed", "app.ready"]);
  const conns = useCall<Conn[]>("connector.list", {}, ["config.changed"]);
  const modules = useModules();
  const sample = samples.find((s) => s.id === picked);
  const list = (conns.data ?? []).filter((c) => c.enabled !== false);
  const isHost = (type: string) => type === "github" || !!modules.data?.types.find((t) => t.kind === "connector" && t.name === type)?.codeHost;
  const fits = (i: SampleInput, c: Conn) => (i.codeHost ? isHost(c.type) : !!i.types?.includes(c.type));
  const typeName = (i: SampleInput) => (i.codeHost ? "GitHub or Azure DevOps" : (i.types ?? []).map((t) => modules.data?.types.find((m) => m.name === t)?.title ?? t).join(" or "));

  /** A sample's needs as chips, ✓ when met. A connection's need is met by a connection of its type. */
  const chips = (s: SampleInfo) => {
    const conn = s.inputs.filter((i) => i.kind === "connection");
    let k = 0;
    return s.needs.map((text) => {
      if (text === "An AI provider") return { text, met: (providers.data?.length ?? 0) > 0 };
      if (text.endsWith(" connection")) return { text, met: list.some((c) => fits(conn[k++]!, c)) };
      return { text, met: null as boolean | null };
    });
  };

  const tile = (s: SampleInfo) => (
    <button key={s.id} role="radio" aria-checked={picked === s.id} className={cls("tile", picked === s.id && "on")} onClick={() => props.onPick(s.id)} data-testid={`example-${s.id}`}>
      <b>{s.title}</b>
      <span className="dim small">{s.description}</span>
      <span className="np-needs small" data-testid={`needs-${s.id}`}>
        <span className="dim">Needs:</span>{" "}
        {chips(s).length ? (
          chips(s).map((c) => (
            <span key={c.text} className={cls("np-chip", c.met === true && "met", c.met === false && "unmet")}>
              {c.met === true ? "✓ " : c.met === false ? "○ " : ""}
              {c.text}
            </span>
          ))
        ) : (
          <span className="dim">nothing else</span>
        )}
      </span>
    </button>
  );

  const ordinary = samples.filter((s) => !s.advanced);
  const advanced = samples.filter((s) => s.advanced);

  return (
    <>
      <div className="np-gallery" role="radiogroup" aria-label="Samples">
        {SAMPLE_TEAMS.map((team) => {
          const mine = ordinary.filter((s) => s.team === team);
          return mine.length ? (
            <section key={team} data-testid={`team-${team}`}>
              <h4>{TEAM_LABEL[team]}</h4>
              <div className="np-examples">{mine.map(tile)}</div>
            </section>
          ) : null;
        })}
        {advanced.length > 0 && (
          <section data-testid="team-advanced">
            <h4>Advanced</h4>
            <div className="np-examples">{advanced.map(tile)}</div>
          </section>
        )}
      </div>
      {sample && (
        <div className="np-questions" data-testid="sample-questions">
          <h3>{sample.title}: what it needs to know</h3>
          {sample.inputs.length === 0 && <p className="dim small">Nothing: it can be added as it is.</p>}
          {sample.inputs.map((i) => (
            <Question key={`${sample.id}/${i.id}`} i={i} {...props} conns={list.filter((c) => fits(i, c))} typeName={typeName(i)} />
          ))}
          <p className="small dim">It arrives Stopped. Try it with a test item before you start it.</p>
        </div>
      )}
    </>
  );
}

function Question({ i, answers, setAnswer, errors, workspace, onSetUp, conns, typeName }: { i: SampleInput; conns: Conn[]; typeName: string } & Parameters<typeof SamplePicker>[0]) {
  const value = answers[i.id] ?? "";
  const err = errors[i.id];
  const connection = i.connection ? answers[i.connection] : undefined;
  const choices = useCall<RepoChoices>(i.kind === "repo" || i.kind === "checkout" ? "project.repo-choices" : null, {}, ["config.changed"]);
  const repoOf = i.kind === "checkout" ? answers[i.repo!] : undefined;
  const touched = useRef(false);

  // One connection of the kind: preselect it. A checkout: from the project's entry for the repo, else the one Night Shift knows.
  useEffect(() => {
    if (i.kind === "connection" && !value && conns.length === 1) setAnswer(i.id, conns[0]!.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conns.length, value]);
  useEffect(() => {
    if (i.kind !== "checkout" || touched.current || !repoOf) return;
    const key = repoOf.toLowerCase();
    const mine = workspace?.repos.find((r) => r.repo.toLowerCase() === key)?.path ?? choices.data?.known[key]?.path ?? choices.data?.connections.flatMap((c) => c.repos).find((r) => r.repo.toLowerCase() === key)?.path;
    if (mine && mine !== value) setAnswer(i.id, mine);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repoOf, workspace, choices.data]);

  const label = needsAnswer(i) ? i.label : `${i.label} (optional)`;
  const field = (input: ReactNode) => (
    <Field label={label} help={i.help}>
      {input}
      {err && (
        <span className="bad small" role="alert" data-testid={`sample-err-${i.id}`}>
          {err}
        </span>
      )}
    </Field>
  );
  const text = (extra: { placeholder?: string } = {}) => <input value={value} onChange={(e) => (i.kind === "checkout" && (touched.current = true), setAnswer(i.id, e.target.value))} data-testid={`sample-q-${i.id}`} {...extra} />;

  switch (i.kind) {
    case "connection":
      if (!conns.length)
        return (
          <div className="field" data-testid={`sample-q-${i.id}`}>
            <span className="field-label">{i.label}</span>
            <p className="small">No {typeName} connection yet.</p>
            <button className="link" onClick={onSetUp} data-testid="sample-set-up">
              Set one up in Settings → Connectors
            </button>
          </div>
        );
      return field(
        <select value={value} onChange={(e) => setAnswer(i.id, e.target.value)} data-testid={`sample-q-${i.id}`}>
          <option value="" disabled>
            Pick a connection
          </option>
          {conns.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>,
      );
    case "channel":
      return (
        <SlackChannels key={connection} connector={connection ?? null} type="slack" status>
          {field(<ChannelInput value={value} onChange={(v) => setAnswer(i.id, v)} testId={`sample-q-${i.id}`} />)}
        </SlackChannels>
      );
    case "repo": {
      const offered: Offer[] = workspace
        ? workspace.repos.filter((r) => r.connector === connection).map((r) => ({ value: r.repo }))
        : (choices.data?.connections.find((c) => c.connector === connection)?.repos ?? []).map((r) => ({ value: r.repo }));
      return field(<SuggestInput offers={offered} onPick={(v) => setAnswer(i.id, v)} value={value} onChange={(e) => setAnswer(i.id, e.target.value)} placeholder="owner/name" data-testid={`sample-q-${i.id}`} />);
    }
    case "checkout":
      return field(text({ placeholder: "Full path, e.g. C:\\code\\app" }));
    case "folder":
      return field(text({ placeholder: "Full path, e.g. C:\\Users\\you\\Documents\\Inbox" }));
    default:
      return field(text());
  }
}

/** A channel box that offers the connection's channels by name. */
function ChannelInput({ value, onChange, testId }: { value: string; onChange(v: string): void; testId: string }) {
  const offers = useContext(Suggestions).slackChannel ?? [];
  return (
    <SuggestInput
      offers={offers.map((x) => (typeof x === "string" ? { value: x } : { value: x.value, label: x.label }))}
      onPick={onChange}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder="#channel"
      data-testid={testId}
    />
  );
}
