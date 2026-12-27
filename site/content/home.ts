/**
 * The Home page's copy, as data, so a test can check it. Change the words here, not in the build.
 * Facts come from README.md, docs/USER-GUIDE.md and samples/*.yaml. No testimonials, user counts,
 * star counts or logos of other companies, and every example is made up.
 */

export interface Step {
  n: string;
  title: string;
  text: string;
}

export interface Chat {
  /** Short name of the tab. */
  tab: string;
  title: string;
  text: string;
  /** Where in Night Shift this starts. */
  start: string;
  bullets: string[];
  /** Label above the conversation, like "Designing a pipeline". */
  mode?: string;
  messages: { role: "you" | "assistant"; text: string; code?: boolean }[];
  /** A draft pipeline card after the last message (steps, with whether each uses AI). */
  draft?: { name: string; steps: { name: string; ai: boolean }[]; button: string; note: string };
  /** Findings, then one button. */
  findings?: { items: string[]; button: string; note: string };
}

export const HOME = {
  title: "Night Shift: your team's work queue, handled overnight",
  description: "Night Shift watches where work arrives and runs it through pipelines of AI and action steps. Choose what runs automatically and what needs your approval. A free, single-user Windows app.",
  pitch: "Your team's work queue, handled overnight, with your approval where it matters.",
  sub: "Night Shift watches where work arrives and runs it through pipelines of AI and action steps. Choose what runs automatically and what needs your approval.",
  facts: "Windows · Free · Your own AI provider",
  honesty: {
    title: "What it is, and what it costs",
    what: "A single-user Windows app. One person installs it on their Windows PC and runs it for the team. It isn't a server or a multi-user service. macOS and Linux aren't supported yet (#141).",
    cost: "Free and open source (MIT). You bring your own AI provider: Claude Code or Codex signed in on your PC, or an Anthropic, OpenAI, Google Gemini or TypeSafe.ai API key, which you pay that provider for.",
  },
  assistant: {
    eyebrow: "The built-in Assistant",
    title: "Just ask the Assistant",
    lead: "Design a pipeline by describing it, find out why an item ended up where it did, and make your pipelines cheaper, all in plain words.",
    note: "Built in: press Ctrl+K. Each question is one AI call on your own provider, recorded in Spend, and budgets apply. Slash commands such as /work and /retry use no AI. The conversations here are made up.",
    chats: [
      {
        tab: "Design a pipeline",
        title: "Design a pipeline",
        text: "Say what you want in plain words. The designer asks one thing at a time, writes the pipeline, checks it, and you import it.",
        start: "Pipelines → New pipeline → Describe it to the Assistant, or /design-pipeline",
        bullets: ["It knows every connector, function and connection you have.", "Ask it to use rules and scripts where they will do, and keep AI for the rest.", "New pipelines arrive stopped, so you can try a test item first."],
        mode: "Designing a pipeline",
        messages: [
          { role: "you", text: "Every new ticket in our Acme Bikes Freshdesk: close the spam, and reply to the rest." },
          { role: "assistant", text: "How should spam be spotted? A list of blocked senders is a rule and uses no AI; I'd keep the AI for the replies." },
          { role: "you", text: "The blocked senders list." },
          { role: "assistant", text: "Here's a draft. It passed a dry run." },
        ],
        draft: {
          name: "Draft: acme-support",
          steps: [
            { name: "New tickets", ai: false },
            { name: "Blocked sender?", ai: false },
            { name: "Close it", ai: false },
            { name: "Draft a reply", ai: true },
            { name: "Reply to the customer", ai: false },
          ],
          button: "Import",
          note: "It arrives stopped, so you can try a test item first.",
        },
      },
      {
        tab: "Explain an item",
        title: "Explain an item",
        text: "Ask why an item ended up where it is: which step ran, what failed, and what to do about it.",
        start: "/explain <work id>, or just ask with the item open",
        bullets: ["With a pipeline or item open, it already knows what you mean.", "Ask why a step is slow without naming it."],
        messages: [
          { role: "you", text: "/explain 1042", code: true },
          {
            role: "assistant",
            text: "#1042 “Brake squeal on Trail 3” is in Needs you. Draft a reply ran, then Reply to the customer failed after its retries: Freshdesk said the ticket was already closed. The customer closed it after the draft started. Retrying would fail the same way. Stop the branch, or add a rules step before the reply that skips closed tickets.",
          },
        ],
      },
      {
        tab: "Make it cheaper",
        title: "Make it cheaper",
        text: "AI Analysis reads how the pipeline has run, step by step, and suggests ways to make it cheaper, such as a cheaper model or a step that needs no AI.",
        start: "AI Analysis on the canvas, /ai-analysis, or /analyze spend",
        bullets: ["It looks at every run of the current version.", "It knows your models' prices and routing.", "One button puts all its changes on the canvas, unsaved until you press Save."],
        mode: "AI Analysis · Request routing",
        messages: [{ role: "you", text: "/ai-analysis Request routing", code: true }, { role: "assistant", text: "Findings, most valuable first:" }],
        findings: {
          items: [
            "Sort it uses AI on every request, but most mention an invoice or a refund and go to billing. A rules step can send those with no AI; only the rest need Sort it.",
            "Sort it only picks one of three channels. An AI Decision Maker is quicker and cheaper for a pick-one choice.",
            "For you: in Settings → AI, a smaller model for Reading new items.",
          ],
          button: "Put these changes on the canvas",
          note: "The change goes on the canvas unsaved until you press Save. A real answer gives figures from your own runs.",
        },
      },
    ] as Chat[],
  },
  how: {
    eyebrow: "How it works",
    title: "Connect it, draw it, approve it",
    steps: [
      { n: "1", title: "Connectors bring work in", text: "A folder, email, Slack, Freshdesk, GitHub, Azure DevOps, any MCP server, the web." },
      { n: "2", title: "Pipelines you draw on a canvas", text: "Triggers bring items in, steps each do one thing (sort, build, write, watch, ask you, wait, join), and lines carry items between them." },
      { n: "3", title: "You approve", text: "Ask me steps, failed steps and approvals come to you." },
    ] as Step[],
  },
  control: {
    eyebrow: "How you stay in control",
    title: "You decide what runs automatically",
    items: [
      "AI steps only read. Every write (a reply, a comment, a push, a pull request) is an action step you can see on the canvas.",
      "Most samples ask before an action. Folder organizer moves clear matches automatically and asks about uncertain files; Status chatbot replies to questions right away; the SDLC set runs on its own, held by labels.",
      "New pipelines arrive stopped.",
      "A test item stops before every action.",
      "Budgets and a cost record for every step.",
      "Everything stays on your PC.",
    ],
  },
  log: {
    title: "One night, start to finish",
    lead: "Triggers watch and schedules fire, and each item runs through its pipeline. Rules, scripts and actions use no AI; AI only drafts. This is a made-up example.",
    rows: [
      { time: "22:10", what: "New ticket from Acme Bikes", kind: "Trigger", ai: false },
      { time: "22:10", what: "Spam or known issue?", kind: "Rules", ai: false },
      { time: "22:11", what: "Draft a reply", kind: "AI Work", ai: true },
      { time: "22:11", what: "Waiting for you: send, note or drop", kind: "Ask me", ai: false },
      { time: "09:00", what: "Stuck pull requests found", kind: "Schedule", ai: false },
    ],
  },
  cost: {
    eyebrow: "Spend less on tokens",
    title: "Pay for AI only where it counts",
    lead: "Most steps can use no AI at all, each job uses the model you pick, and AI Analysis finds what is left to save.",
    tiles: [
      { ai: false, name: "Rules", text: "Decide by your rules." },
      { ai: false, name: "Code", text: "Your function or script, sandboxed." },
      { ai: false, name: "Actions", text: "Write with functions, not AI." },
      { ai: true, name: "AI Decision Maker", text: "A quick, cheap pick-one." },
      { ai: true, name: "AI Work", text: "Only where judgement is needed." },
    ],
  },
  teams: {
    title: "Examples by team",
    lead: "Each bar is a sample's steps. Start from one in the app, or describe your own to the Assistant.",
  },
  connectors: {
    title: "Connectors",
    items: ["Folder", "Email", "Slack", "Freshdesk", "GitHub", "Azure DevOps", "MCP servers", "Web"],
  },
  download: {
    title: "Night Shift for Windows",
    button: "Download for Windows",
    note: "Needs no admin rights. Not code-signed yet, so Windows may ask you to confirm.",
    /** Shown once winget support (#140) ships. Leave empty until then. */
    winget: "",
  },
  demo: {
    title: "See it work",
    caption: "A short demo with made-up files and simulated AI responses.",
  },
};

export const CONNECTOR_GLYPHS: Record<string, string> = {
  Folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  Email: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/>',
  Slack: '<path d="M4 5h16v11H9l-5 4z"/><path d="M8 10h8M8 13h5"/>',
  Freshdesk: '<path d="M4 14v-2a8 8 0 0 1 16 0v2"/><rect x="3" y="13" width="4" height="6" rx="1.5"/><rect x="17" y="13" width="4" height="6" rx="1.5"/>',
  GitHub: '<circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="9" r="2"/><path d="M6 7v10M18 11c0 4-6 3-12 6"/>',
  "Azure DevOps": '<rect x="3" y="4" width="5" height="16" rx="1"/><rect x="10" y="4" width="5" height="10" rx="1"/><rect x="17" y="4" width="4" height="13" rx="1"/>',
  "MCP servers": '<path d="M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4"/>',
  Web: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18"/>',
};
