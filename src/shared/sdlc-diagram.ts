/**
 * The SDLC set drawn as one process: its pipelines side by side, the labels each step adds and
 * removes, when each label is on the issue, how SDLC Reset starts an issue over, how SDLC Close
 * split issues closes an issue that was split into sub-issues, and how SDLC 5 announces each release.
 *
 * The labels, their colours, the review holds and the timeline are read from the sample files, so they
 * follow the pipelines. The words in the boxes are written here: each box names the steps it stands
 * for, and `sdlcDiagramProblems` (checked by test/sample-docs.test.ts) says when a step is in no box, a
 * box names a step that's gone, or a label change isn't shown. Change the boxes with the pipelines.
 */

type Line = string | { chips: "takes" | "holds" | "added" | "removed" };
interface Box {
  title: string;
  body?: Line[];
  /** The pipeline steps this box stands for. */
  steps: string[];
  /** Steps whose label changes the box's words already tell, so no chip is drawn. */
  told?: string[];
}
interface Column {
  id: string;
  boxes: Box[];
  /** When it adds sdlc:needs-you, in words, and the steps that do it. */
  asks: { lines: string[]; steps: string[] };
}

const TAKES: Line = { chips: "takes" };
const HOLDS: Line = { chips: "holds" };
const ADDED: Line = { chips: "added" };
const REMOVED: Line = { chips: "removed" };

const FAIL = ["fail-label", "fail-ask", "fail-clear"];
const NO_PR = ["nopr-label", "nopr-ask", "nopr-clear"];
const HOLD = ["hold-push", "hold-label", "hold-ask", "hold-clear"];

/** SDLC 1 to 4. Every column has the same rows, so they line up. */
const COLUMNS: Column[] = [
  {
    id: "sdlc-intent",
    boxes: [
      { title: "Takes open issues with", body: [TAKES, "and no stage label yet"], steps: ["issues"] },
      { title: "Lock the issue", body: [ADDED], steps: ["lock"] },
      {
        title: "AI writes the intent",
        body: ["What is asked and why, posted as a", "comment. Or splits it: each part a", "sub-issue at the next stage, the", "original labelled sdlc:split"],
        steps: ["intent", "post", "make-parts", "link-parts", "say-split", "mark-split", "untriage-split", "unlock-split"],
        told: ["mark-split", "untriage-split", "unlock-split"],
      },
      { title: "Set the issue type", body: ["Bug or Feature"], steps: ["set-type"] },
      { title: "Hand on to SDLC 2", body: [ADDED, REMOVED], steps: ["stage", "untriage"] },
      { title: "Unlock", body: [REMOVED], steps: ["unlock"] },
    ],
    asks: { lines: ["A step failed"], steps: [...FAIL, "action"] },
  },
  {
    id: "sdlc-spec",
    boxes: [
      { title: "Takes open issues with", body: [TAKES, "Not assigned to someone else. Held", "by a blocking issue, or by", HOLDS], steps: ["issues"] },
      { title: "Lock, assign to you", body: [ADDED, "Assigned until SDLC 3 has built it"], steps: ["lock", "assign"] },
      {
        title: "AI decides: spec, close, wait, split",
        body: ["Close: says why, closes it", "Blocked: links blockers", "Split: parts go to SDLC 1 as", "sub-issues, original sdlc:split", "Each unassigns and unlocks"],
        steps: ["assess", "ask-no-change", "say-why", "close", "unassign-closed", "unlock-closed", "link", "say-blocked", "unassign-blocked", "unlock-blocked", "make-parts", "link-parts", "say-split", "mark-split", "unstage-split", "unassign-split", "unlock-split"],
        told: ["unlock-closed", "unlock-blocked", "mark-split", "unstage-split", "unlock-split"],
      },
      { title: "Write spec, open draft PR", body: ["Label goes on the pull request", ADDED], steps: ["spec", "push", "open-pr", "label-pr"] },
      { title: "Hand on to SDLC 3", body: [ADDED, REMOVED], steps: ["stage", "unstage"] },
      { title: "Unlock", body: [REMOVED, "Cancelled: also unassigns you"], steps: ["unlock", "cancel-unlock", "cancel-needs", "cancel-unassign"], told: ["cancel-needs"] },
    ],
    asks: { lines: ["A step failed, or the", "spec needs your decision"], steps: [...FAIL, "fail-unassign", "fail-unlock", ...HOLD] },
  },
  {
    id: "sdlc-build",
    boxes: [
      { title: "Takes open issues with", body: [TAKES, "Held by either of", HOLDS], steps: ["issues"] },
      { title: "Lock the issue", body: [ADDED], steps: ["lock"] },
      { title: "AI builds on the same branch", body: ["Follows the plan, adds tests, writes a", "decision record, removes the spec"], steps: ["find-pr", "build", "distill"] },
      { title: "Push and mark the PR ready", body: ["A PR in each repo it changed, and", "the build summary on the issue's PR"], steps: ["push", "say-built", "ready"] },
      { title: "Hand on to SDLC 4", body: [ADDED, REMOVED], steps: ["stage", "unstage"] },
      { title: "Auto-merge on, then unlock", body: ["Off for several PRs, or with", HOLDS, "Unassigns you, also if cancelled", REMOVED], steps: ["labels", "auto-merge", "say-review", "unassign", "unlock", "cancel-unlock", "cancel-needs", "cancel-unassign"], told: ["cancel-needs"] },
    ],
    asks: { lines: ["A step failed, no PR, or the", "build needs your decision"], steps: [...FAIL, "fail-unassign", "fail-unlock", ...NO_PR, ...HOLD] },
  },
  {
    id: "sdlc-mergeable",
    boxes: [
      { title: "Takes open issues with", body: [TAKES, "and finds the PR from its branch"], steps: ["issues", "find-pr"] },
      { title: "No lock", body: ["It follows the PRs until they merge"], steps: [] },
      {
        title: "Watch the PRs every minute",
        body: ["Updates the branch; AI fixes conflicts", "and checks, three tries each"],
        steps: ["settle", "watch", "update", "conflict-tries", "resolve", "push-fix", "open-more", "diagnose", "check-tries", "fix-checks", "ready"],
      },
      { title: "Merge when checks pass", body: ["When all can; the issue's repo last.", "Held by", HOLDS], steps: ["labels", "review-wait", "auto-merge", "merge"] },
      { title: "PR merged, issue closed", body: [REMOVED], steps: ["unstage"] },
      { title: "Check the base branch", body: ["After 10 minutes. If its checks fail,", "it asks you; nothing is reverted"], steps: ["after-merge", "base-checks"] },
    ],
    asks: { lines: ["A step failed, no PR, one was closed,", "out of tries, or the base broke"], steps: [...FAIL, ...NO_PR, "stuck-label", "stuck-ask", "stuck-clear", "broken-label", "broken-ask", "broken-clear"] },
  },
];

const RESET: Column & { widths: number[] } = {
  id: "sdlc-reset",
  boxes: [
    { title: "You add", body: ["to the open issue, any time", TAKES], steps: ["issues"] },
    { title: "Undo the work", body: ["Cancels its open items,", "closes the PRs, deletes", "the branches"], steps: ["cancel", "close-prs"] },
    { title: "Clear the labels, unassign you", body: [REMOVED], steps: ["clear-1", "clear-2", "clear-3", "clear-4", "clear-5", "clear-6"] },
    { title: "Comment, then remove", body: [REMOVED, "Review labels are kept"], steps: ["say-reset", "unreset"] },
    { title: "Back to SDLC 1", body: [ADDED], steps: ["retriage"] },
  ],
  widths: [206, 200, 396, 206, 166],
  asks: { lines: [], steps: ["fail-label", "fail-ask"] },
};

const CLOSE: Column & { widths: number[] } = {
  id: "sdlc-close-split",
  boxes: [
    { title: "Takes open issues with", body: [TAKES], steps: ["issues"] },
    { title: "Watch the sub-issues", body: ["Every hour, until all of them are closed"], steps: ["watch"] },
    { title: "Comment, then close it", body: ["Closed as completed. With no", "sub-issues left, it asks you"], steps: ["say-done", "close", "ask-no-parts"] },
  ],
  widths: [300, 420, 400],
  asks: { lines: [], steps: [] },
};

const RELEASE: Column & { widths: number[] } = {
  id: "sdlc-release",
  boxes: [
    { title: "A stable release is published", body: ["Checked every five minutes;", "pre-releases are skipped"], steps: ["releases"] },
    { title: "AI writes the announcement", body: ["From the release's notes only,", "short and playful"], steps: ["announce"] },
    { title: "Post to Discord", body: ["Through the Discord connection,", "without asking: the release is the OK"], steps: ["send-post"] },
  ],
  widths: [360, 360, 400],
  asks: { lines: [], steps: [] },
};

const NEEDS_YOU = "sdlc:needs-you";
const LOCK = "sdlc:running";

/** A sample file, parsed: only what the drawing reads. */
export interface SdlcDoc {
  sample?: { inputs?: { id: string; default?: string }[] };
  pipelines: { id: string; name: string; requirements?: any[]; triggers?: any[]; steps?: any[] }[];
}

interface Pipe {
  id: string;
  name: string;
  trigger: string;
  takes: string[];
  holds: string[];
  steps: Map<string, { kind: string; added: string[]; removed: string[]; holds: string[]; onPr: boolean }>;
}

const uniq = (a: string[]) => [...new Set(a)];

function read(docs: SdlcDoc[]) {
  const colors = new Map<string, string>();
  const pipes = new Map<string, Pipe>();
  for (const doc of docs) {
    const p = doc.pipelines[0]!;
    const fill = (s: unknown) => String(s ?? "").replace(/\$\{([\w-]+)\}/g, (all, id) => doc.sample?.inputs?.find((i) => i.id === id)?.default ?? all);
    for (const r of p.requirements ?? []) if (r.label && r.color) colors.set(fill(r.label), String(r.color));
    const t = p.triggers?.[0];
    const terms = [...fill(t?.query?.search).matchAll(/(^|\s)(-?)label:(?:"([^"]+)"|(\S+))/g)].map((m) => ({ no: m[2] === "-", label: (m[3] ?? m[4])! }));
    pipes.set(p.id, {
      id: p.id,
      name: p.name,
      trigger: String(t?.id ?? ""),
      takes: terms.filter((x) => !x.no).map((x) => x.label),
      holds: terms.filter((x) => x.no && x.label.startsWith("review:")).map((x) => x.label),
      steps: new Map(
        (p.steps ?? []).map((s) => [
          String(s.id),
          {
            kind: String(s.kind),
            added: s.tool === "add_labels" ? (s.input?.labels ?? []).map(fill) : [],
            removed: s.tool === "remove_label" ? [fill(s.input?.label)] : [],
            holds: (s.rules ?? []).flatMap((r: any) => [...String(r.if).matchAll(/labels contains '([^']+)'/g)].map((m) => m[1]!)),
            onPr: s.input?.ref === "{{pr}}",
          },
        ]),
      ),
    });
  }
  return { colors, pipes };
}

const changes = (p: Pipe, b: Box) => {
  const of = (key: "added" | "removed" | "holds") => uniq(b.steps.filter((id) => !b.told?.includes(id)).flatMap((id) => p.steps.get(id)?.[key] ?? []));
  const first = b.steps.includes(p.trigger);
  return { takes: first ? p.takes : [], holds: uniq([...(first ? p.holds : []), ...of("holds")]), added: of("added"), removed: of("removed") };
};

/** What in the drawing no longer matches the sample pipelines. Empty when it's up to date. */
export function sdlcDiagramProblems(docs: SdlcDoc[]): string[] {
  const out: string[] = [];
  const { colors, pipes } = read(docs);
  for (const col of [...COLUMNS, RESET, CLOSE, RELEASE]) {
    const p = pipes.get(col.id);
    if (!p) {
      out.push(`${col.id}: no such pipeline`);
      continue;
    }
    const named = [...col.boxes.flatMap((b) => b.steps), ...col.asks.steps];
    for (const id of named) if (id !== p.trigger && !p.steps.has(id)) out.push(`${col.id}: a box names the step "${id}", which the pipeline doesn't have`);
    for (const [id, s] of p.steps) if (s.kind !== "join" && !named.includes(id)) out.push(`${col.id}: the step "${id}" is in no box`);
    for (const b of col.boxes) {
      const c = changes(p, b);
      for (const key of ["takes", "holds", "added", "removed"] as const) {
        const shown = (b.body ?? []).some((l) => typeof l !== "string" && l.chips === key);
        if (c[key].length && !shown) out.push(`${col.id}: "${b.title}" doesn't show the labels ${key}: ${c[key].join(", ")}`);
        if (!c[key].length && shown) out.push(`${col.id}: "${b.title}" says it shows labels ${key}, but its steps have none`);
      }
      for (const l of [...c.takes, ...c.holds, ...c.added, ...c.removed]) if (!colors.has(l)) out.push(`${col.id}: the label "${l}" has no color in any requirements`);
    }
    for (const id of col.asks.steps) for (const l of p.steps.get(id)?.added ?? []) if (l !== NEEDS_YOU) out.push(`${col.id}: "${id}" adds ${l}, which the Waiting for you row doesn't show`);
  }
  return out;
}

/** The labels the set uses, with their colours (six hex digits). */
export const sdlcLabels = (docs: SdlcDoc[]): Map<string, string> => read(docs).colors;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
/** Black or white, whichever reads better on a label's colour. */
export const inkOn = (hex: string) => {
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return r! * 0.299 + g! * 0.587 + b! * 0.114 > 150 ? "#10131a" : "#ffffff";
};

// Sizes, in the drawing's own units.
const X0 = 178;
const CW = 286;
const GAP = 26;
const ROW_GAP = 14;
const LEFT = 30;
const END = X0 + 4 * CW + 3 * GAP;
const WIDTH = END + 24;
const cx = (i: number) => X0 + i * (CW + GAP);
const chipWidth = (s: string) => Math.round(s.length * 7.3 + 18);

const text = (x: number, y: number, s: string, c: string, attrs = "") => `<text x="${x}" y="${y}" class="${c}"${attrs}>${esc(s)}</text>`;
const arrow = (d: string, c = "sd-a") => `<path d="${d}" class="${c}" marker-end="url(#sd-arrow)"/>`;

const STYLE = `.sd{display:block;width:100%;height:auto;font-family:"Segoe UI",system-ui,sans-serif}
.sd text{fill:var(--sd-ink);font-size:13.5px}.sd .sd-h{font-size:14.5px;font-weight:600}.sd .sd-g{font-size:14px;font-weight:600}.sd .sd-t{fill:var(--sd-muted)}.sd .sd-c{font-size:12.5px;font-weight:600}
.sd .sd-hh{font-size:16.5px;font-weight:700;fill:var(--sd-bg)}.sd .sd-rh{font-size:16.5px;font-weight:700}.sd .sd-h2{font-size:18px;font-weight:700}
.sd-head{fill:var(--sd-ink)}.sd-b{fill:var(--sd-box)}.sd-first{fill:var(--sd-box);stroke:var(--sd-ink);stroke-width:1.5}.sd-none{fill:none;stroke:var(--sd-line);stroke-dasharray:5 4}
.sd-a{fill:none;stroke:var(--sd-ink);stroke-width:1.6}.sd-back{fill:none;stroke:var(--sd-red);stroke-width:2}.sd-r{stroke:var(--sd-line)}.sd-d{stroke:var(--sd-line);stroke-dasharray:3 4}`;

/**
 * The drawing, as an `<svg>` string. Its colours come from the CSS variables --sd-ink, --sd-muted,
 * --sd-box, --sd-line, --sd-bg and --sd-red, which the page around it sets.
 */
export function sdlcDiagram(docs: SdlcDoc[]): string {
  const { colors, pipes } = read(docs);
  const color = (l: string) => `#${colors.get(l) ?? "888888"}`;
  const ink = (l: string) => inkOn(colors.get(l) ?? "888888");
  const named = (l: string, op: string) => (op ? `${op} ${l}` : l);
  let o = "";

  const chip = (x: number, y: number, label: string, op: "" | "+" | "−") => {
    const s = named(label, op);
    const w = chipWidth(s);
    o +=
      op === "−"
        ? `<rect x="${x + 1}" y="${y + 1}" width="${w - 2}" height="20" rx="10" fill="none" stroke="${color(label)}" stroke-width="2" stroke-dasharray="4 3"/>${text(x + w / 2, y + 15.5, s, "sd-c", ' text-anchor="middle"')}`
        : `<rect x="${x}" y="${y}" width="${w}" height="22" rx="11" fill="${color(label)}"/>${text(x + w / 2, y + 15.5, s, "sd-c", ` text-anchor="middle" style="fill:${ink(label)}"`)}`;
  };

  /** Lays a box's lines out, drawing them when `at` is given. Returns its height. */
  const layout = (p: Pipe, b: Box, width: number, at?: { x: number; y: number }): number => {
    const c = changes(p, b);
    let y = 12;
    if (at) o += text(at.x + 12, at.y + y + 13, b.title, "sd-h");
    y += 20;
    for (const l of b.body ?? []) {
      if (typeof l === "string") {
        if (at) o += text(at.x + 12, at.y + y + 13, l, "sd-t");
        y += 19;
        continue;
      }
      const op = l.chips === "added" ? "+" : l.chips === "removed" ? "−" : "";
      let x = 12;
      for (const label of c[l.chips]) {
        const w = chipWidth(named(label, op));
        if (x > 12 && x + w > width - 10) {
          x = 12;
          y += 27;
        }
        if (at) chip(at.x + x, at.y + y, label, op);
        x += w + 6;
      }
      y += 27;
    }
    return y + 8;
  };
  const rect = (x: number, y: number, w: number, h: number, c: string) => (o += `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="6" class="${c}"/>`);

  const cols = COLUMNS.map((c) => ({ ...c, pipe: pipes.get(c.id)! }));
  const rows = cols[0]!.boxes.length;
  const heights = Array.from({ length: rows }, (_, r) => Math.max(...cols.map((c) => layout(c.pipe, c.boxes[r]!, CW))));
  const top = 56;
  const ry = (r: number) => top + heights.slice(0, r).reduce((a, h) => a + h + ROW_GAP, 0);

  cols.forEach((c, i) => {
    const x = cx(i);
    o += `<rect x="${x}" y="4" width="${CW}" height="38" rx="6" class="sd-head"/>${text(x + 12, 29, c.pipe.name, "sd-hh")}`;
    c.boxes.forEach((b, r) => {
      rect(x, ry(r), CW, heights[r]!, r === 0 ? "sd-first" : b.steps.length ? "sd-b" : "sd-none");
      layout(c.pipe, b, CW, { x, y: ry(r) });
      if (r) o += arrow(`M${x + 40} ${ry(r) - ROW_GAP}V${ry(r) - 2}`);
    });
    // The next pipeline can take the issue once the last box has taken the lock off.
    if (i < cols.length - 1) o += arrow(`M${x + CW} ${ry(rows - 1) + 42}H${x + CW + GAP / 2}V${ry(0) + 36}H${x + CW + GAP - 2}`);
  });
  ["Starts when", "Lock", "Work", "", "Hand on", "Finish"].forEach((s, r) => s && (o += text(LEFT, ry(r) + 25, s, "sd-g")));
  o += text(LEFT, ry(0) + 44, "the label is on", "sd-t");

  // When each label is on: a bar from the box that adds it to the box that removes it.
  const at = (c: number, r: number) => cx(c) + (CW * (r + 0.5)) / rows;
  const find = (label: string, key: "added" | "removed"): number[] => cols.flatMap((c, i) => c.boxes.flatMap((b, r) => (changes(c.pipe, b)[key].includes(label) ? [at(i, r)] : [])));
  const timeline = ry(rows) + 48;
  o += text(LEFT, timeline - 16, "When each label is on the issue", "sd-h2");
  const lanes = [34, 34, 34, 34, 60, 52].reduce<number[]>((a, h) => [...a, a.at(-1)! + h], [timeline]);
  const bottom = lanes.at(-1)!;
  ["Start label", "Stage labels", "Lock", "PR label", "Review holds", "Waiting for you"].forEach((s, k) => (o += `<line x1="${LEFT}" x2="${END}" y1="${lanes[k]}" y2="${lanes[k]}" class="sd-r"/>${text(LEFT, lanes[k]! + 22, s, "sd-g")}`));
  o += `<line x1="${LEFT}" x2="${END}" y1="${bottom}" y2="${bottom}" class="sd-r"/>`;
  for (let i = 0; i < cols.length; i++) o += `<line x1="${cx(i) - GAP / 2}" x2="${cx(i) - GAP / 2}" y1="${timeline}" y2="${bottom}" class="sd-d"/>`;
  const bar = (a: number, b: number, lane: number, label: string, s = label) =>
    (o += `<rect x="${a}" y="${lanes[lane]! + 6}" width="${Math.max(0, b - a - 2)}" height="22" rx="4" fill="${color(label)}"/>${text(a + 10, lanes[lane]! + 21.5, s, "sd-c", ` style="fill:${ink(label)}"`)}`);

  const start = cols[0]!.pipe.takes[0]!;
  bar(cx(0), find(start, "removed")[0] ?? END, 0, start);
  const onPr = uniq(cols.flatMap((c) => [...c.pipe.steps.values()].filter((s) => s.onPr).flatMap((s) => s.added)));
  for (const label of uniq(cols.flatMap((c) => c.boxes.flatMap((b) => changes(c.pipe, b).added)))) {
    const from = find(label, "added");
    const to = find(label, "removed");
    const lane = onPr.includes(label) ? 3 : label === LOCK ? 2 : 1;
    from.forEach((x, k) => bar(x, to[k] ?? END, lane, label, to[k] === undefined ? `${label}, on the pull request; never removed` : label));
  }
  const hold = (x: number, label: string, n: number) => chip(x - chipWidth(label) / 2, lanes[4]! + 6 + n * 26, label, "");
  cols.forEach((c, i) => c.pipe.holds.forEach((l, n) => hold(cx(i) - GAP / 2, l, n)));
  const held = new Map<string, number>();
  cols.forEach((c, i) => c.boxes.forEach((b, r) => b.steps.flatMap((id) => c.pipe.steps.get(id)?.holds ?? []).forEach((l) => held.set(l, at(i, r)))));
  for (const [l, x] of held) hold(x, l, 0);
  o += text(cx(0), lanes[4]! + 22, "You add and remove", "sd-t") + text(cx(0), lanes[4]! + 40, "these; no pipeline does", "sd-t");
  cols.forEach((c, i) => {
    const y = lanes[5]!;
    o += `<rect x="${cx(i)}" y="${y + 6}" width="${CW}" height="40" rx="4" fill="none" stroke="${color(NEEDS_YOU)}" stroke-dasharray="5 4"/><circle cx="${cx(i) + 14}" cy="${y + 26}" r="5" fill="${color(NEEDS_YOU)}"/>`;
    c.asks.lines.forEach((l, j) => (o += text(cx(i) + 28, y + (c.asks.lines.length > 1 ? 23 : 31) + j * 17, l, "sd-t")));
  });
  o += text(LEFT, lanes[5]! + 40, NEEDS_YOU, "sd-t");

  // Reset, as a row of its own, going back to the first pipeline.
  const rp = pipes.get(RESET.id)!;
  const ryTop = bottom + 40;
  const reset = rp.takes[0]!;
  o += `<rect x="${X0}" y="${ryTop}" width="${END - X0}" height="38" rx="6" fill="${color(reset)}"/>${text(X0 + 12, ryTop + 25, `${rp.name}: start an issue over, from any stage`, "sd-rh", ` style="fill:${ink(reset)}"`)}`;
  const by = ryTop + 50;
  const bh = Math.max(...RESET.boxes.map((b, i) => layout(rp, b, RESET.widths[i]!)));
  const gap = (END - X0 - RESET.widths.reduce((a, b) => a + b, 0)) / (RESET.boxes.length - 1);
  let x = X0;
  RESET.boxes.forEach((b, i) => {
    rect(x, by, RESET.widths[i]!, bh, i ? "sd-b" : "sd-first");
    layout(rp, b, RESET.widths[i]!, { x, y: by });
    if (i) o += arrow(`M${x - gap} ${by + bh / 2}H${x - 2}`);
    x += RESET.widths[i]! + gap;
  });
  const back = by + bh + 34;
  o += arrow(`M${END - 60} ${by + bh}V${back - 12}H12V${ry(0) + 60}H${X0 - 2}`, "sd-back");
  o += text(X0, back - 18, `The issue starts again with ${start}`, "sd-t");

  // Close split issues, as a row of its own: the original of a split issue, once its parts are done.
  const cp = pipes.get(CLOSE.id);
  let h = back;
  if (cp) {
    const split = cp.takes[0]!;
    const ct = back + 20;
    o += `<rect x="${X0}" y="${ct}" width="${END - X0}" height="38" rx="6" fill="${color(split)}"/>${text(X0 + 12, ct + 25, `${cp.name}: the original of a split issue, once its parts are done`, "sd-rh", ` style="fill:${ink(split)}"`)}`;
    const cy = ct + 50;
    const ch = Math.max(...CLOSE.boxes.map((b, i) => layout(cp, b, CLOSE.widths[i]!)));
    const cg = (END - X0 - CLOSE.widths.reduce((a, b) => a + b, 0)) / (CLOSE.boxes.length - 1);
    let x2 = X0;
    CLOSE.boxes.forEach((b, i) => {
      rect(x2, cy, CLOSE.widths[i]!, ch, i ? "sd-b" : "sd-first");
      layout(cp, b, CLOSE.widths[i]!, { x: x2, y: cy });
      if (i) o += arrow(`M${x2 - cg} ${cy + ch / 2}H${x2 - 2}`);
      x2 += CLOSE.widths[i]! + cg;
    });
    h = cy + ch + 16;
  }

  // Release announcements, as a row of its own: not handed issues, it follows the repo's releases.
  const lp = pipes.get(RELEASE.id);
  if (lp) {
    const lt = h + 20;
    o += `<rect x="${X0}" y="${lt}" width="${END - X0}" height="38" rx="6" class="sd-head"/>${text(X0 + 12, lt + 25, `${lp.name}: each new stable release, announced`, "sd-hh")}`;
    const ly = lt + 50;
    const lh = Math.max(...RELEASE.boxes.map((b, i) => layout(lp, b, RELEASE.widths[i]!)));
    const lg = (END - X0 - RELEASE.widths.reduce((a, b) => a + b, 0)) / (RELEASE.boxes.length - 1);
    let x3 = X0;
    RELEASE.boxes.forEach((b, i) => {
      rect(x3, ly, RELEASE.widths[i]!, lh, i ? "sd-b" : "sd-first");
      layout(lp, b, RELEASE.widths[i]!, { x: x3, y: ly });
      if (i) o += arrow(`M${x3 - lg} ${ly + lh / 2}H${x3 - 2}`);
      x3 += RELEASE.widths[i]! + lg;
    });
    h = ly + lh + 16;
  }

  return `<svg class="sd" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${WIDTH} ${h}" role="img" aria-label="${esc(SDLC_ALT)}"><style>${STYLE}</style><defs><marker id="sd-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="8" markerHeight="8" markerUnits="userSpaceOnUse" orient="auto"><path d="M0 0L8 4L0 8z" fill="context-stroke"/></marker></defs>${o}</svg>`;
}

export const SDLC_ALT = "A GitHub issue moves through SDLC 1 Intent, SDLC 2 Spec and plan, SDLC 3 Build and SDLC 4 Keep PRs mergeable. Each hands it on by adding its stage label. SDLC 1 or 2 can split an issue into sub-issues, and SDLC Close split issues closes the original once they are all closed. SDLC Reset clears the labels and sends it back to the start. SDLC 5 Release announcements posts an announcement to Discord for each new stable release.";
