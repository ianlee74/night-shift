import { useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Field, SuggestInput, Suggestions, type Offer } from "../../components";
import { cls, useCall } from "../../lib";
import type {
  SampleAdded,
  SampleInfo,
  SampleInput,
} from "../../../shared/samples";
import type { Workspace } from "../../../shared/workspace";
import { SlackChannels } from "../settings/shared";
import { drawable, Preview } from "./preview";
import {
  allAnswered,
  answersFor,
  asked,
  needsAnswer,
  questionKey,
  type CartAnswers,
  type SetupPage,
} from "./sample-cart";
import { useNeeds } from "./SampleChooser";

/**
 * New pipeline → Set up: the cart's questions, a page at a time. Each question is asked once for every
 * sample that asks it ("Used by …"); a sample with nothing new to ask shares the page where its
 * questions were asked. "Answer differently for one of them" splits a page's answers by sample.
 */

interface RepoChoices {
  connections: {
    connector: string;
    repos: { repo: string; path?: string }[];
  }[];
  known: Record<string, { path?: string }>;
}

export function SampleSetup(props: {
  cart: SampleInfo[];
  pages: SetupPage[];
  at: number;
  users: Record<string, string[]>;
  answers: CartAnswers;
  setShared(key: string, value: string): void;
  setOwn(sample: string, input: string, value: string): void;
  split: boolean;
  setSplit(on: boolean): void;
  /** The last dry run of each sample on the page, for its current answers (null while one runs). */
  dry: Record<string, SampleAdded | null>;
  projectName: string;
  workspace?: Workspace;
  onSetUp(): void;
}) {
  const { cart, pages, at, users, answers, split, dry } = props;
  const needs = useNeeds();
  const page = pages[at]!;
  const here = page.samples
    .map((id) => cart.find((s) => s.id === id)!)
    .filter(Boolean);
  const title = (id: string) => cart.find((s) => s.id === id)?.title ?? id;
  const names = (ids: string[]) =>
    ids.length <= 2
      ? ids.map(title).join(" and ")
      : `${ids.slice(0, -1).map(title).join(", ")} and ${title(ids.at(-1)!)}`;
  const [tab, setTab] = useState(page.samples[0]!);
  useEffect(() => setTab(page.samples[0]!), [at, page.samples]);

  /** Each question first asked here, with a sample that asks it (whose other answers it refers to). */
  const shared = page.keys.map((key) => {
    const s = cart.find((x) =>
      x.inputs.some((i) => asked(i) && questionKey(x, i) === key),
    )!;
    return {
      key,
      s,
      i: s.inputs.find((i) => asked(i) && questionKey(s, i) === key)!,
    };
  });
  const reused = [
    ...new Set(
      here.flatMap((s) =>
        s.inputs
          .filter((i) => asked(i) && !page.keys.includes(questionKey(s, i)))
          .map((i) => i.label),
      ),
    ),
  ];
  const errorFor = (key: string) => {
    for (const s of here) {
      const i = s.inputs.find((x) => asked(x) && questionKey(s, x) === key);
      const err = i && dry[s.id]?.answerErrors[i.id];
      if (err) return err;
    }
    return undefined;
  };
  const question = (
    s: SampleInfo,
    i: SampleInput,
    set: (id: string, v: string) => void,
    err: string | undefined,
    note?: string,
  ) => (
    <Question
      key={`${s.id}/${i.id}`}
      i={i}
      answers={answersFor(s, answers)}
      setAnswer={set}
      error={err}
      note={note}
      workspace={props.workspace}
      onSetUp={props.onSetUp}
      conns={needs.connections.filter((c) => needs.fits(i, c))}
      typeName={needs.typeName(i)}
    />
  );

  return (
    <div className="np-setup">
      <section className="np-setup-main">
        {pages.length > 1 && (
          <div
            className="np-progress small"
            aria-label="Pages"
            data-testid="setup-progress"
          >
            <span className="dim">
              Page {at + 1} of {pages.length}
            </span>
            {pages.map((p, n) => (
              <span
                key={n}
                className={cls("np-chip", n < at && "met", n === at && "now")}
              >
                {n < at ? "✓ " : ""}
                {p.samples.map(title).join(" + ")}
              </span>
            ))}
          </div>
        )}
        <h3 style={{ margin: 0 }} data-testid="setup-title">
          {names(page.samples)}
        </h3>
        {here.length > 1 && !split && (
          <p className="dim">
            {page.keys.length
              ? `They ask the same questions, so each is asked once here and used for all ${here.length}.`
              : "Nothing new to ask: they use your earlier answers."}
          </p>
        )}
        {here.length === 1 && <p className="dim">{here[0]!.description}</p>}
        {!split ? (
          <div className="np-qs" data-testid="sample-questions">
            {shared.map(({ key, s, i }) => {
              const by = users[key] ?? [];
              return question(
                s,
                i,
                (id, v) => {
                  const target = s.inputs.find((x) => x.id === id)!;
                  props.setShared(questionKey(s, target), v);
                },
                errorFor(key),
                by.length > 1
                  ? `Used by ${by.length === here.length && by.every((x) => page.samples.includes(x)) ? (by.length === 2 ? "both" : `all ${by.length}`) : names(by)}`
                  : undefined,
              );
            })}
            {!shared.length && here.every((s) => !s.inputs.some(asked)) && (
              <p className="dim small">
                Nothing to ask: {here.length === 1 ? "it" : "they"} can be added
                as {here.length === 1 ? "it is" : "they are"}.
              </p>
            )}
          </div>
        ) : (
          <div className="np-qs" data-testid="sample-questions">
            {here.map((s) => {
              const mine = s.inputs.filter(
                (i) => asked(i) && page.keys.includes(questionKey(s, i)),
              );
              return (
                mine.length > 0 && (
                  <fieldset key={s.id} className="np-own">
                    <legend>{s.title}</legend>
                    {mine.map((i) =>
                      question(
                        s,
                        i,
                        (id, v) => props.setOwn(s.id, id, v),
                        dry[s.id]?.answerErrors[i.id],
                      ),
                    )}
                  </fieldset>
                )
              );
            })}
          </div>
        )}
        {here.length > 1 && page.keys.length > 0 && (
          <button
            className="link small"
            style={{ alignSelf: "flex-start" }}
            onClick={() => props.setSplit(!split)}
            data-testid="setup-split"
          >
            {split
              ? "Use the same answers for all of them"
              : "Answer differently for one of them"}
          </button>
        )}
        {reused.length > 0 && (
          <p className="small dim">
            Also uses your earlier answers: {reused.join(", ")}.
          </p>
        )}
        {here.every((s) => allAnswered(s, answers)) && (
          <Checked here={here} dry={dry} projectName={props.projectName} />
        )}
        <p className="small dim">
          Settings with a default (a label, a schedule) aren't asked: each
          pipeline starts as the sample has it. Change any of them on the
          pipeline before you start it.
        </p>
      </section>
      <aside className="np-setup-side">
        {here.length > 1 && (
          <div className="row" role="tablist" aria-label="Pipeline to preview">
            {here.map((s) => (
              <button
                key={s.id}
                role="tab"
                aria-selected={tab === s.id}
                className={cls("np-tab", tab === s.id && "on")}
                onClick={() => setTab(s.id)}
              >
                {s.title}
              </button>
            ))}
          </div>
        )}
        {(() => {
          const s = here.find((x) => x.id === tab) ?? here[0]!;
          const d = dry[s.id];
          return (
            <Preview
              pipeline={drawable(d?.pipeline.yaml ?? s.yaml)}
              problems={d?.problems}
            />
          );
        })()}
      </aside>
    </div>
  );
}

/** What the dry runs found: answers to fix, else each pipeline's problems, else that all is well. */
function Checked({
  here,
  dry,
  projectName,
}: {
  here: SampleInfo[];
  dry: Record<string, SampleAdded | null>;
  projectName: string;
}) {
  if (here.some((s) => !dry[s.id]))
    return <p className="small dim">Checking…</p>;
  if (here.some((s) => Object.keys(dry[s.id]!.answerErrors).length))
    return null;
  const errors = here.flatMap((s) =>
    dry[s.id]!.problems.filter((p) => p.level === "error"),
  );
  if (!errors.length)
    return (
      <p className="small ok-text" data-testid="setup-checked">
        ✓ Checked against {projectName}: nothing to fix
        {here.length > 1 ? " in any of them" : ""}.
      </p>
    );
  return (
    <p className="small warn-text" data-testid="setup-checked">
      {errors.length} {errors.length === 1 ? "problem" : "problems"} to fix
      before {here.length > 1 ? "they" : "it"} can start; see the preview. You
      can still add {here.length > 1 ? "them" : "it"} now.
    </p>
  );
}

interface Conn {
  id: string;
  name: string;
  type: string;
}

/** One question: a connection to pick, a channel, a repo, a checkout, a folder or text. */
function Question({
  i,
  answers,
  setAnswer,
  error,
  note,
  workspace,
  onSetUp,
  conns,
  typeName,
}: {
  i: SampleInput;
  answers: Record<string, string>;
  setAnswer(id: string, v: string): void;
  error?: string;
  note?: string;
  workspace?: Workspace;
  onSetUp(): void;
  conns: Conn[];
  typeName: string;
}) {
  const value = answers[i.id] ?? "";
  const connection = i.connection ? answers[i.connection] : undefined;
  const choices = useCall<RepoChoices>(
    i.kind === "repo" || i.kind === "checkout" ? "project.repo-choices" : null,
    {},
    ["config.changed"],
  );
  const repoOf = i.kind === "checkout" ? answers[i.repo!] : undefined;
  const touched = useRef(false);

  // One connection of the kind: preselect it. A checkout: from the project's entry for the repo, else the one Night Shift knows.
  useEffect(() => {
    if (i.kind === "connection" && !value && conns.length === 1)
      setAnswer(i.id, conns[0]!.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conns.length, value]);
  useEffect(() => {
    if (i.kind !== "checkout" || touched.current || !repoOf) return;
    const key = repoOf.toLowerCase();
    const mine =
      workspace?.repos.find((r) => r.repo.toLowerCase() === key)?.path ??
      choices.data?.known[key]?.path ??
      choices.data?.connections
        .flatMap((c) => c.repos)
        .find((r) => r.repo.toLowerCase() === key)?.path;
    if (mine && mine !== value) setAnswer(i.id, mine);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repoOf, workspace, choices.data]);

  const label = needsAnswer(i) ? i.label : `${i.label} (optional)`;
  const field = (input: ReactNode) => (
    <Field label={label} help={i.help}>
      {input}
      {note && (
        <span className="small dim" data-testid={`sample-shared-${i.id}`}>
          {note}
        </span>
      )}
      {error && (
        <span
          className="bad small"
          role="alert"
          data-testid={`sample-err-${i.id}`}
        >
          {error}
        </span>
      )}
    </Field>
  );
  const text = (extra: { placeholder?: string } = {}) => (
    <input
      value={value}
      onChange={(e) => (
        i.kind === "checkout" && (touched.current = true),
        setAnswer(i.id, e.target.value)
      )}
      data-testid={`sample-q-${i.id}`}
      {...extra}
    />
  );

  switch (i.kind) {
    case "connection":
      if (!conns.length)
        return (
          <div className="field" data-testid={`sample-q-${i.id}`}>
            <span className="field-label">{i.label}</span>
            <p className="small">No {typeName} connection yet.</p>
            <button
              className="link"
              onClick={onSetUp}
              data-testid="sample-set-up"
            >
              Set one up in Settings → Connectors
            </button>
          </div>
        );
      return field(
        <select
          value={value}
          onChange={(e) => setAnswer(i.id, e.target.value)}
          data-testid={`sample-q-${i.id}`}
        >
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
        <SlackChannels
          key={connection}
          connector={connection ?? null}
          type="slack"
          status
        >
          {field(
            <ChannelInput
              value={value}
              onChange={(v) => setAnswer(i.id, v)}
              testId={`sample-q-${i.id}`}
            />,
          )}
        </SlackChannels>
      );
    case "repo": {
      const offered: Offer[] = workspace
        ? workspace.repos
            .filter((r) => r.connector === connection)
            .map((r) => ({ value: r.repo }))
        : (
            choices.data?.connections.find((c) => c.connector === connection)
              ?.repos ?? []
          ).map((r) => ({ value: r.repo }));
      return field(
        <SuggestInput
          offers={offered}
          onPick={(v) => setAnswer(i.id, v)}
          value={value}
          onChange={(e) => setAnswer(i.id, e.target.value)}
          placeholder="owner/name"
          data-testid={`sample-q-${i.id}`}
        />,
      );
    }
    case "checkout":
      return field(text({ placeholder: "Full path, e.g. C:\\code\\app" }));
    case "folder":
      return field(
        text({
          placeholder: "Full path, e.g. C:\\Users\\you\\Documents\\Inbox",
        }),
      );
    default:
      return field(text());
  }
}

/** A channel box that offers the connection's channels by name. */
function ChannelInput({
  value,
  onChange,
  testId,
}: {
  value: string;
  onChange(v: string): void;
  testId: string;
}) {
  const offers = useContext(Suggestions).slackChannel ?? [];
  return (
    <SuggestInput
      offers={offers.map((x) =>
        typeof x === "string"
          ? { value: x }
          : { value: x.value, label: x.label },
      )}
      onPick={onChange}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder="#channel"
      data-testid={testId}
    />
  );
}
