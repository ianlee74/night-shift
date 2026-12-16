import { useMemo, useState } from "react";
import { Markdown } from "../../Markdown";
import { cls, useCall } from "../../lib";
import { SAMPLE_TEAMS, TEAM_LABEL, type SampleGroup, type SampleInfo, type SampleInput } from "../../../shared/samples";
import { useModules } from "../settings/shared";
import { asked } from "./sample-cart";
import { sampleChips } from "./sample-needs";
import { drawable, Preview } from "./preview";

/**
 * New pipeline → Choose: every sample and group in a list down the left (by team, groups with their
 * samples under them, a search box on top), and the one picked on the right. A sample's page says what
 * it does and what setting it up asks, with Add to cart; a group's page is a guide to how its samples
 * work together, and its samples are added one by one. The list marks what's in the cart.
 */

interface Conn {
  id: string;
  name: string;
  type: string;
  enabled?: boolean;
}

export type Picked = { group: string } | { sample: string };

/** What a sample needs, as chips marked met or not. */
export function useNeeds() {
  const providers = useCall<unknown[]>("provider.list", {}, ["config.changed", "app.ready"]);
  const conns = useCall<Conn[]>("connector.list", {}, ["config.changed"]);
  const modules = useModules();
  const list = (conns.data ?? []).filter((c) => c.enabled !== false);
  const isHost = (type: string) => type === "github" || !!modules.data?.types?.find((t) => t.kind === "connector" && t.name === type)?.codeHost;
  const fits = (i: SampleInput, c: Conn) => (i.codeHost ? isHost(c.type) : !!i.types?.includes(c.type));
  const typeName = (i: SampleInput) => (i.codeHost ? "GitHub or Azure DevOps" : (i.types ?? []).map((t) => modules.data?.types?.find((m) => m.name === t)?.title ?? t).join(" or "));
  return {
    connections: list,
    fits,
    typeName,
    chips: (s: SampleInfo) => sampleChips(s, { hasProvider: (providers.data?.length ?? 0) > 0, connections: list, fits }),
  };
}

/** The steps a sample's pipeline has, in file order, with its triggers first. */
function stepNames(s: SampleInfo): { triggers: string[]; steps: { name: string; ai: boolean }[] } {
  const p = drawable(s.yaml);
  if (!p) return { triggers: [], steps: [] };
  return { triggers: p.triggers.map((t) => t.name ?? t.id), steps: p.steps.map((x) => ({ name: x.name, ai: x.kind === "build" || (x.kind === "decision" && (x.method === "ai" || x.method === "decider")) })) };
}

const SHOWN_STEPS = 11;

export function SampleChooser({ samples, groups, cart, onToggle, picked, onPick }: { samples: SampleInfo[]; groups: SampleGroup[]; cart: string[]; onToggle(id: string): void; picked: Picked | null; onPick(p: Picked): void }) {
  const [q, setQ] = useState("");
  const needs = useNeeds();
  const term = q.trim().toLowerCase();
  const hit = (s: SampleInfo) => !term || `${s.title} ${s.description} ${s.needs.join(" ")}`.toLowerCase().includes(term);
  const groupOf = (s: SampleInfo) => groups.find((g) => g.id === s.group);
  const inCart = (id: string) => cart.includes(id);

  // Per team: its rows in gallery order; a group sits where its first sample would, with its samples under it.
  const teams = useMemo(() => {
    const rows = (list: SampleInfo[]) => {
      const out: ({ sample: SampleInfo } | { group: SampleGroup; members: SampleInfo[] })[] = [];
      for (const s of list) {
        const g = groupOf(s);
        if (!g) out.push({ sample: s });
        else if (!out.some((r) => "group" in r && r.group.id === g.id)) out.push({ group: g, members: list.filter((x) => x.group === g.id) });
      }
      return out;
    };
    const shown = samples.filter((s) => hit(s) || (!!groupOf(s) && `${groupOf(s)!.title} ${groupOf(s)!.description}`.toLowerCase().includes(term)));
    return [
      ...SAMPLE_TEAMS.map((team) => ({ id: team, label: TEAM_LABEL[team], rows: rows(shown.filter((s) => s.team === team && !s.advanced)) })),
      { id: "advanced", label: "Advanced", rows: rows(shown.filter((s) => s.advanced)) },
    ].filter((t) => t.rows.length);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [samples, groups, term]);

  const isOn = (p: Picked) => !!picked && ("group" in p ? "group" in picked && picked.group === p.group : "sample" in picked && picked.sample === p.sample);
  const item = (s: SampleInfo, sub = false) => (
    <button key={s.id} role="option" aria-selected={isOn({ sample: s.id })} className={cls("np-it", sub && "sub", isOn({ sample: s.id }) && "on")} onClick={() => onPick({ sample: s.id })} data-testid={`example-${s.id}`}>
      <span className="np-it-name">{s.title}</span>
      {inCart(s.id) ? (
        <span className="np-it-mark ok-text" data-testid={`in-cart-${s.id}`}>
          ✓ In cart
        </span>
      ) : (
        needs.chips(s).some((c) => c.met === false) && <span className="np-it-mark warn-text">Needs setting up</span>
      )}
    </button>
  );

  const group = picked && "group" in picked ? groups.find((g) => g.id === picked.group) : undefined;
  const sample = picked && "sample" in picked ? samples.find((s) => s.id === picked.sample) : undefined;

  return (
    <div className="np-choose">
      <nav className="np-list" aria-label="Samples">
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search samples" aria-label="Search samples" data-testid="sample-search" />
        <div role="listbox" aria-label="Samples and groups">
          {teams.map((t) => (
            <section key={t.id} data-testid={`team-${t.id}`}>
              <h4>{t.label}</h4>
              {t.rows.map((r) =>
                "sample" in r ? (
                  item(r.sample)
                ) : (
                  <div key={r.group.id}>
                    <button role="option" aria-selected={isOn({ group: r.group.id })} className={cls("np-it", "np-it-group", isOn({ group: r.group.id }) && "on")} onClick={() => onPick({ group: r.group.id })} data-testid={`group-${r.group.id}`}>
                      <span className="np-it-name">{r.group.title}</span>
                      <span className="np-it-mark dim">Group</span>
                    </button>
                    {r.members.map((s) => item(s, true))}
                  </div>
                ),
              )}
            </section>
          ))}
          {!teams.length && <p className="dim small">No sample matches "{q.trim()}".</p>}
        </div>
      </nav>
      <div className="np-page">
        {group ? (
          <GroupPage group={group} samples={samples} inCart={inCart} onToggle={onToggle} onPick={onPick} />
        ) : sample ? (
          <SamplePage sample={sample} group={groupOf(sample)} inCart={inCart(sample.id)} onToggle={() => onToggle(sample.id)} onPick={onPick} chips={needs.chips(sample)} />
        ) : (
          <p className="dim">Pick a sample on the left to see what it does. Add as many as you like to the cart; you set them up on the next step.</p>
        )}
      </div>
    </div>
  );
}

function CartButton({ on, onToggle, testId, small }: { on: boolean; onToggle(): void; testId: string; small?: boolean }) {
  return on ? (
    <span className="row np-cart-on">
      <span className="ok-text small">✓ In cart</span>
      <button className={cls("link", "small")} onClick={onToggle} data-testid={`${testId}-remove`}>
        Remove
      </button>
    </span>
  ) : (
    <button className={cls(!small && "primary", small && "small")} onClick={onToggle} data-testid={testId}>
      Add to cart
    </button>
  );
}

function GroupPage({ group, samples, inCart, onToggle, onPick }: { group: SampleGroup; samples: SampleInfo[]; inCart(id: string): boolean; onToggle(id: string): void; onPick(p: Picked): void }) {
  const members = group.members.map((id) => samples.find((s) => s.id === id)).filter((s): s is SampleInfo => !!s);
  return (
    <article className="np-doc" data-testid={`group-page-${group.id}`}>
      <div className="row">
        <h3 style={{ margin: 0 }}>{group.title}</h3>
        <span className="badge accent">Group of {members.length}</span>
      </div>
      <p className="dim">{group.description} A group is a guide: add the pipelines you want one by one, here or from the list.</p>
      <h4>How they work together</h4>
      <Markdown text={group.guide} />
      <h4>Pipelines in this group</h4>
      <ul className="np-members">
        {members.map((s) => (
          <li key={s.id}>
            <button className="link" onClick={() => onPick({ sample: s.id })}>
              {s.title}
            </button>
            <span className="dim small grow">{s.description}</span>
            <CartButton on={inCart(s.id)} onToggle={() => onToggle(s.id)} testId={`add-${s.id}`} small />
          </li>
        ))}
      </ul>
    </article>
  );
}

function SamplePage({ sample, group, inCart, onToggle, onPick, chips }: { sample: SampleInfo; group?: SampleGroup; inCart: boolean; onToggle(): void; onPick(p: Picked): void; chips: ReturnType<ReturnType<typeof useNeeds>["chips"]> }) {
  const [drawn, setDrawn] = useState(false);
  const { triggers, steps } = useMemo(() => stepNames(sample), [sample]);
  const questions = sample.inputs.filter(asked).map((i) => i.label);
  const defaults = sample.inputs.filter((i) => !asked(i)).map((i) => i.label);
  return (
    <article className="np-doc" data-testid={`sample-page-${sample.id}`}>
      <div className="row">
        <div className="grow">
          <h3 style={{ margin: 0 }}>{sample.title}</h3>
          <span className="small dim">
            {sample.advanced ? "Advanced" : TEAM_LABEL[sample.team]}
            {group && (
              <>
                {" · part of "}
                <button className="link small" onClick={() => onPick({ group: group.id })}>
                  {group.title}
                </button>
              </>
            )}
          </span>
        </div>
        <CartButton on={inCart} onToggle={onToggle} testId={`add-${sample.id}`} />
      </div>
      <p>{sample.description}</p>
      <div className="np-needs small" data-testid={`needs-${sample.id}`}>
        <span className="dim">Needs:</span>
        {chips.length ? (
          chips.map((c) => (
            <span key={c.text} className={cls("np-chip", c.met === true && "met", c.met === false && "unmet")}>
              {c.met === true ? "✓ " : c.met === false ? "○ " : ""}
              {c.text}
            </span>
          ))
        ) : (
          <span className="dim">nothing else</span>
        )}
      </div>
      <h4>What it does, step by step</h4>
      <div className="np-steps" aria-label="Its steps">
        {triggers.map((t) => (
          <span key={`t-${t}`} className="np-step trig">
            When: {t}
          </span>
        ))}
        {steps.slice(0, SHOWN_STEPS).map((x, n) => (
          <span key={n} className="np-step">
            {x.name}
            {x.ai && <span className="dim"> · AI</span>}
          </span>
        ))}
      </div>
      <p className="small dim">
        {steps.length > SHOWN_STEPS ? `And ${steps.length - SHOWN_STEPS} more. ` : ""}
        <button className="link small" onClick={() => setDrawn(!drawn)} data-testid="sample-drawn">
          {drawn ? "Hide the drawing" : "See it drawn"}
        </button>
      </p>
      {drawn && <Preview pipeline={drawable(sample.yaml)} />}
      <h4>What setting it up asks</h4>
      <p className="small">{questions.length ? questions.join(" · ") : "Nothing: it can be added as it is."}</p>
      {defaults.length > 0 && <p className="small dim">Not asked: {defaults.join(", ")}. It starts as the sample has it; change it on the pipeline before you start it.</p>}
    </article>
  );
}
