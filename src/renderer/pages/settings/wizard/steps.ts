import { labelOf, unwrap, type JsonSchema } from "../../../../shared/form";

/**
 * The guided setup for each connector type, as plain data: which of the type's real settings and
 * secrets each step asks for, and the help shown beside them. Nothing here invents a setting: a
 * test checks every name against the connector's own schema, and any setting no step names is
 * offered on a last "More options" step, so a wizard never hides one.
 *
 * Every wizard ends with the same two steps: Test (a real check) and Done.
 */

/** A setting shown on a step: always, or only while another setting has a given value. */
export type FieldRef = string | { key: string; when: { key: string; is: unknown } };

export interface StepDef {
  id: string;
  /** Short name on the step rail. */
  label: string;
  /** The step's heading: a question or an instruction. */
  title: string;
  intro?: string;
  /** How-to lines shown beside the fields (where to get a token, what it needs). */
  help?: string[];
  fields?: FieldRef[];
  /** Settings most people leave alone, folded under "More options" on this step. */
  more?: FieldRef[];
  secrets?: FieldRef[];
  /** Secrets the connector can't work without: Next waits for them. */
  needSecrets?: FieldRef[];
  /** Settings that are optional in the schema but that this step can't go on without. */
  needFields?: FieldRef[];
  /**
   * A part of the step drawn by its own component: the Script wizard's first step, or the GitHub
   * App choice (enter an App ID, or be walked through making the app).
   */
  custom?: "script-source" | "github-app";
  /** Settings and secrets the custom part draws itself, so the step doesn't draw them again. */
  drawn?: string[];
}

export interface WizardDef {
  steps: StepDef[];
  /** What the Test step does, in a sentence. */
  test: string;
  /** What to do next, shown on Done. */
  done: string;
}

const WATCH_NEXT = "What to take in and how often are chosen where it's used: in a pipeline's trigger, pick this connection under Watch, then what to take in and how often to check.";
const NOTICE_NEXT = "It's ready to carry notices: choose it wherever a pipeline step sends a notice.";
const GRANT_NEXT = "Pipeline steps can use it once you give them access: on a pipeline's canvas, add it to an AI step's Connections it may read, or call its tools from an action.";

export const WIZARDS: Record<string, WizardDef> = {
  folder: {
    steps: [
      {
        id: "folder",
        label: "Pick the folder",
        title: "Which folder should Night Shift watch?",
        intro: "New files in this folder (and the folders inside it) become work.",
        help: ["Type or paste the folder's full path, e.g. D:\\Invoices\\inbox. A shared drive works too.", "The folder must already exist: the test on the last step checks that Night Shift can read it."],
        fields: ["dir"],
      },
      {
        id: "files",
        label: "Which files",
        title: "Which files should become work?",
        intro: "New files that match are picked up once they stop changing. Everything else in the folder is left alone.",
        help: ["Patterns use * for any name and ** for any number of folders: *.pdf takes PDFs at the top, **/*.pdf takes PDFs anywhere inside.", "A pipeline can narrow this further in its own Watch step."],
        fields: ["include", "exclude", "watch"],
        more: ["maxFileMb", "maxBodyKb", "settleMs"],
      },
    ],
    test: "Checks that the folder exists and can be read.",
    done: WATCH_NEXT,
  },

  github: {
    steps: [
      {
        id: "sign-in",
        label: "Sign in",
        title: "How should Night Shift sign in to GitHub?",
        help: [
          "The usual way needs no token: Night Shift uses the GitHub CLI's sign-in on this computer, and acts as you. If you haven't signed in, run gh auth login in a terminal once.",
          "A token: choose \"A token saved in Night Shift\" and paste a personal access token (github.com → Settings → Developer settings → Personal access tokens; a fine-grained one, limited to your repos, is best). It needs Issues and Pull requests (read and write), and Contents if pipelines push code.",
          "A GitHub App acts as its own bot account, with short-lived tokens and only the repos you install it on. If you have one, enter its App ID and its private key. If not, choose \"Walk me through making one\": it opens GitHub with the app filled in and shows each click.",
        ],
        fields: ["token"],
        custom: "github-app",
        drawn: ["appId", "appKey"],
        secrets: [{ key: "token", when: { key: "token", is: "secret" } }],
        needSecrets: [{ key: "appKey", when: { key: "token", is: "app" } }],
        needFields: [{ key: "appId", when: { key: "token", is: "app" } }],
        more: ["installationId", "apiBase"],
      },
      {
        id: "merging",
        label: "Merging",
        title: "How should it merge pull requests?",
        intro: "Used when a pipeline's action merges a pull request.",
        fields: ["mergeMethod"],
      },
    ],
    test: "Signs in to GitHub and says who it signed in as.",
    done: "Which repos it works in is set per project: add them in Projects → Settings, with each one's local checkout. What to take in is a trigger's search: in a pipeline, add a trigger on this connection and design its search.",
  },

  "azure-devops": {
    steps: [
      {
        id: "where",
        label: "Organization",
        title: "Which Azure DevOps organization?",
        intro: "The name in your Azure DevOps address: dev.azure.com/<organization>. For Azure DevOps Server, leave it empty and give the collection's address instead.",
        fields: ["organization"],
        more: ["serverUrl"],
      },
      {
        id: "sign-in",
        label: "Sign in",
        title: "How should Night Shift sign in to Azure DevOps?",
        help: [
          "The usual way: a personal access token (Azure DevOps → User settings → Personal access tokens). Give it Work Items (read and write) and Code (read and write), and Code (status) to see branch policies. It acts as you.",
          "The Azure CLI needs no token saved here: Night Shift uses the az login on this computer, and acts as you. Run az login in a terminal once.",
          "A service principal acts as its own identity, with short-lived tokens and only the projects you give it. Register an app in Microsoft Entra, give it a client secret, add it to the organization (Organization settings → Users) with Basic access, then enter its tenant id, client id and secret.",
        ],
        fields: ["token", { key: "tenantId", when: { key: "token", is: "app" } }, { key: "clientId", when: { key: "token", is: "app" } }],
        secrets: [
          { key: "token", when: { key: "token", is: "secret" } },
          { key: "clientSecret", when: { key: "token", is: "app" } },
        ],
        needSecrets: [
          { key: "token", when: { key: "token", is: "secret" } },
          { key: "clientSecret", when: { key: "token", is: "app" } },
        ],
        needFields: [
          { key: "tenantId", when: { key: "token", is: "app" } },
          { key: "clientId", when: { key: "token", is: "app" } },
        ],
      },
      {
        id: "work",
        label: "Work items",
        title: "What should new work items be, and how are pull requests merged?",
        intro: "New work items are made as this type: pick one of your projects' types. Merging is used when a pipeline's action merges a pull request.",
        fields: ["workItemType", "mergeMethod"],
      },
    ],
    test: "Signs in to Azure DevOps and says who it signed in as.",
    done: "Which repos it works in is set per project: add them in Projects → Settings (as project/repo), with each one's local checkout. What to take in is a trigger's search: in a pipeline, add a trigger on this connection and design its search. Pipelines made for GitHub work here by switching their steps to this connection.",
  },

  freshdesk: {
    steps: [
      {
        id: "helpdesk",
        label: "Helpdesk and key",
        title: "Which helpdesk, and its API key",
        help: [
          "The address is the one you open Freshdesk at, e.g. acme.freshdesk.com.",
          "The API key: in Freshdesk, click your profile picture → Profile settings → View API key.",
          "Night Shift acts as the agent the key belongs to, so that agent must be allowed to view tickets, and to add notes and replies if pipelines will answer.",
        ],
        fields: ["domain"],
        secrets: ["apiKey"],
        needSecrets: ["apiKey"],
      },
      {
        id: "options",
        label: "Options",
        title: "Reading limits",
        intro: "Optional: the default works.",
        fields: ["maxPages"],
        more: ["baseUrl"],
      },
    ],
    test: "Asks Freshdesk who the API key belongs to.",
    done: WATCH_NEXT,
  },

  email: {
    steps: [
      {
        id: "server",
        label: "Mail server",
        title: "Which mail server sends the notices?",
        help: ["Gmail: smtp.gmail.com, port 465, secure from the start.", "Outlook / Microsoft 365: smtp.office365.com, port 587, upgrade to secure.", "For any other provider, look up its SMTP (outgoing mail) settings."],
        fields: ["host", "port", "security"],
        more: ["allowPrivate"],
      },
      {
        id: "sign-in",
        label: "Sign in",
        title: "The account it signs in with",
        help: [
          "The sign-in name is usually your email address.",
          "Gmail needs an app password, not your normal one: Google Account → Security → 2-Step Verification → App passwords.",
          "Leave both empty only if your mail server needs no sign-in.",
        ],
        fields: ["username"],
        secrets: ["password"],
      },
      {
        id: "people",
        label: "From and to",
        title: "Who are the notices from, and who gets them?",
        intro: "Only the recipients listed here are ever mailed.",
        fields: ["from", "to", "subjectPrefix"],
      },
    ],
    test: "Checks the settings and that the password is saved. It doesn't contact the mail server: press Send a test message to prove mail gets through.",
    done: NOTICE_NEXT,
  },

  discord: {
    steps: [
      {
        id: "webhook",
        label: "Webhook",
        title: "A channel's webhook (optional with a bot)",
        intro: "The quickest way to post notices to one Discord channel. Leave this empty if you set up a bot on the next page: it can post to any channel it's in.",
        help: [
          "In Discord, open the channel's settings (the cog beside its name) → Integrations → Webhooks → New Webhook.",
          "Click the new webhook, then Copy Webhook URL, and paste it here.",
          "Anyone with the URL can post to the channel, so it's kept as a secret.",
        ],
        secrets: ["url"],
        fields: ["username"],
      },
      {
        id: "bot",
        label: "Bot",
        title: "A bot (optional)",
        intro: "With a bot, each step that posts a notice can choose its channel, and messages that @mention the bot can start work and get a reply. Leave this empty to post only through the webhook.",
        help: [
          "Open discord.com/developers/applications → New Application, and name it what people should @mention, e.g. NightShift.",
          "On its Bot page, check that Username is that name too (it can differ), then press Reset Token, copy the token and paste it here.",
          "To add it to your server: OAuth2 → URL Generator, tick bot, then View Channels, Send Messages, Read Message History and Add Reactions, and open the URL it makes.",
          "It needs none of the Privileged Gateway Intents: Discord always gives a bot the messages that mention it.",
        ],
        secrets: ["botToken"],
        more: ["live", "lookbackHours", "baseUrl"],
      },
    ],
    test: "Asks Discord about the bot and the webhook, whichever you set up. Nothing is posted unless you press Send a test message.",
    done: "For notices, choose it wherever a pipeline step sends one, and with a bot, the Channel to post to. For @mentions, pick it under Watch in a pipeline's trigger, with the channels to watch.",
  },

  webhook: {
    steps: [
      {
        id: "webhook",
        label: "Service and URL",
        title: "Which service, and its webhook URL",
        help: [
          "Microsoft Teams: in the channel, ⋯ → Workflows → \"Post to a channel when a webhook request is received\", then copy the URL it gives.",
          "Slack: an Incoming Webhook URL from your Slack app's settings.",
          "Any other service: the URL it gives for incoming messages. Choose Other and Night Shift posts a title and text as JSON.",
        ],
        fields: ["format"],
        secrets: ["url"],
        needSecrets: ["url"],
        more: ["allowPrivate"],
      },
    ],
    test: "Checks the webhook URL is saved. A webhook can't be checked without posting: press Send a test message to prove it works.",
    done: NOTICE_NEXT,
  },

  mcp: {
    steps: [
      {
        id: "connect",
        label: "Connect",
        title: "How does Night Shift reach the server?",
        help: [
          "A program: the server's instructions give a command such as npx -y @scope/server. Put the first word in Program and each other word in Arguments.",
          "A web address: paste the server's URL.",
          "The program is started directly, not through a command prompt.",
        ],
        fields: ["transport", { key: "command", when: { key: "transport", is: "stdio" } }, { key: "args", when: { key: "transport", is: "stdio" } }, { key: "url", when: { key: "transport", is: "http" } }],
        more: [{ key: "cwd", when: { key: "transport", is: "stdio" } }],
      },
      {
        id: "keys",
        label: "Keys",
        title: "Does the server need a key?",
        intro: "Skip this step if it doesn't.",
        help: [
          "Paste the key as the token secret, then say where the server expects it: an environment setting for a program (e.g. GITHUB_TOKEN → token), or a header for a web address (e.g. Authorization → token).",
          "Never put a key in the plain settings: those are stored as ordinary text.",
        ],
        secrets: ["token"],
        fields: [
          { key: "secretEnv", when: { key: "transport", is: "stdio" } },
          { key: "env", when: { key: "transport", is: "stdio" } },
          { key: "secretHeaders", when: { key: "transport", is: "http" } },
          { key: "headers", when: { key: "transport", is: "http" } },
        ],
      },
      {
        id: "tools",
        label: "Tools",
        title: "Which tools only read?",
        intro: "Night Shift treats every tool as one that makes changes unless you list it as read-only, so only an action can use it (AI steps read only).",
        help: ["You can leave these empty now and come back after the test: the Done step lists the tools the server offers."],
        fields: ["readTools", "writeTools", "hideTools", "trustReadOnlyHints"],
        more: ["timeoutSec"],
      },
    ],
    test: "Starts or connects to the server and asks it for its tools.",
    done: GRANT_NEXT,
  },

  script: {
    steps: [
      {
        id: "program",
        label: "The script",
        title: "Which script finds the work?",
        intro: "On each check Night Shift runs a program and takes in the work items it prints. No AI is used to run it.",
        custom: "script-source",
        fields: ["command", "args"],
        more: ["cwd"],
      },
      {
        id: "options",
        label: "Options and secrets",
        title: "What the script needs",
        help: [
          "A key or password the script needs: paste it as the token or password secret, then name the environment setting the script reads it from under Secret environment settings.",
          "Secret values reach the script only that way, and are removed from anything logged.",
        ],
        fields: ["timeoutSec", "env", "secretEnv"],
        secrets: ["token", "password"],
      },
    ],
    test: "Runs the program once, exactly as a pipeline's check would, and reads what it prints. Nothing is queued and no AI is used.",
    done: WATCH_NEXT,
  },

  "web-search": {
    steps: [
      {
        id: "service",
        label: "Search service",
        title: "Which search service?",
        help: [
          "The AI provider's own web search needs no key and nothing else here.",
          "Brave Search: make a key at brave.com/search/api and paste it as apiKey.",
          "Tavily: make a key at tavily.com and paste it as apiKey.",
        ],
        fields: ["backend"],
        secrets: ["apiKey"],
        more: ["baseUrl"],
      },
      {
        id: "sites",
        label: "Websites",
        title: "Which websites may be read?",
        intro: "Leave both empty to allow any public website.",
        fields: ["allowedDomains", "blockedDomains"],
      },
      {
        id: "limits",
        label: "Limits",
        title: "How much searching per piece of work?",
        fields: ["maxSearchesPerItem", "maxFetchesPerItem", "maxPageKb"],
      },
    ],
    test: "Checks the search service is chosen and, for Brave or Tavily, that its key is saved. It doesn't run a search.",
    done: GRANT_NEXT,
  },
};

export const fieldKey = (f: FieldRef) => (typeof f === "string" ? f : f.key);

/** Every setting a wizard's steps name. */
export const namedFields = (def: WizardDef) => def.steps.flatMap((s) => [...[...(s.fields ?? []), ...(s.more ?? [])].map(fieldKey), ...(s.drawn ?? [])]);

/**
 * The steps for a type: its own, plus a "More options" step for any setting none of them names
 * (so a newer connector's settings are never hidden). A type with no wizard of its own (a folder
 * module's connector) gets one Settings step with everything.
 */
export function stepsFor(type: string, schemaKeys: string[], secrets: string[]): WizardDef {
  const def = WIZARDS[type];
  if (!def) {
    return {
      steps: [{ id: "settings", label: "Settings", title: "This connector's settings", fields: schemaKeys, secrets }],
      test: "Asks the connector whether it can reach its service.",
      done: "It's ready to use in pipelines.",
    };
  }
  const named = new Set(namedFields(def));
  const namedSecrets = new Set(def.steps.flatMap((s) => [...(s.secrets ?? []).map(fieldKey), ...(s.drawn ?? [])]));
  const restFields = schemaKeys.filter((k) => !named.has(k));
  const restSecrets = secrets.filter((n) => !namedSecrets.has(n));
  if (!restFields.length && !restSecrets.length) return def;
  return { ...def, steps: [...def.steps, { id: "more", label: "More options", title: "Other settings", intro: "Settings this guide doesn't cover.", fields: restFields, secrets: restSecrets }] };
}

/** How many steps the rail shows for a type (its own steps, then Test and Done). */
export const stepCount = (type: string) => (WIZARDS[type]?.steps.length ?? 1) + 2;

// ───────────────────────── schema helpers ─────────────────────────

type Config = Record<string, unknown>;

const props = (schema: JsonSchema | null | undefined) => (schema ? (unwrap(schema).properties ?? {}) : {});

/** Whether a step's setting is shown now (some only apply to one way of connecting). */
export function visible(f: FieldRef, config: Config, schema: JsonSchema | null | undefined): boolean {
  if (typeof f === "string") return true;
  const p = props(schema)[f.when.key];
  const cur = config[f.when.key] ?? (p ? unwrap(p).default : undefined);
  return cur === f.when.is;
}

/** The type's schema cut down to one setting, so a step draws just that field. */
export function subSchema(schema: JsonSchema | null | undefined, key: string): JsonSchema | null {
  const p = props(schema)[key];
  if (!schema || !p) return null;
  return { type: "object", properties: { [key]: p }, required: (unwrap(schema).required ?? []).filter((k) => k === key) };
}

const isEmpty = (v: unknown) => v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0);

/** The settings among `keys` that must be filled in and aren't yet. */
export function missing(schema: JsonSchema | null | undefined, config: Config, keys: string[]): string[] {
  const required = schema ? (unwrap(schema).required ?? []) : [];
  return keys.filter((k) => required.includes(k) && isEmpty(config[k]));
}

/** A setting's plain name, as its form field shows it. */
export function fieldLabel(schema: JsonSchema | null | undefined, key: string): string {
  const p = props(schema)[key];
  return p ? labelOf(key, p) : key;
}
