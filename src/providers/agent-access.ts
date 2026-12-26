import path from "node:path";

/**
 * Permission rules every Claude Code run gets on top of its step's own (rule syntax:
 * https://code.claude.com/docs/en/permissions). Deny rules win over any allow rule, so these hold
 * whatever the step or project lists. They bind Claude Code's file tools and the shell commands it
 * can read (cat, head…), not a program a shell command starts: they narrow what a run fed by a
 * stranger's text can read, and are no sandbox.
 */

/** Files and folders under your user folder that hold sign-ins and keys ("/**": the whole folder). */
const CREDENTIALS = [
  ".ssh/**",
  ".gnupg/**",
  ".aws/**",
  ".azure/**",
  ".kube/**",
  ".config/gcloud/**",
  ".config/gh/**",
  ".config/git/credentials",
  ".docker/config.json",
  ".git-credentials",
  ".netrc",
  "_netrc",
  ".npmrc",
  ".pypirc",
  ".m2/settings.xml",
  ".cargo/credentials.toml",
  ".claude.json",
  ".claude/.credentials.json",
  ".codex/auth.json",
  "AppData/Roaming/GitHub CLI/**",
  "AppData/Roaming/gcloud/**",
  "AppData/Roaming/NuGet/NuGet.Config",
  "AppData/Roaming/Microsoft/Credentials/**",
  "AppData/Roaming/Microsoft/Protect/**",
  "AppData/Local/Microsoft/Credentials/**",
  "AppData/Local/Google/Chrome/User Data/**",
  "AppData/Local/Microsoft/Edge/User Data/**",
  "AppData/Roaming/Mozilla/Firefox/**",
  "Library/Keychains/**",
  "Library/Application Support/Google/Chrome/**",
  ".local/share/keyrings/**",
  ".mozilla/**",
  ".config/google-chrome/**",
];

/**
 * What an agent has no business reading in Night Shift's own folder. Named one by one: the folder
 * also holds runs' worktrees (`workspaces`) and staged plugin skills, and a deny rule for the whole
 * folder couldn't let those through.
 */
const HOME = ["secrets.json", "secrets.json.*", "install-token", "pipe", "night-shift.db*", "transcripts/**", "logs/**", "backups/**", "update-backups/**", "reports/**", "designer/**", "providers/**/.credentials.json", "providers/**/.claude.json", "providers/**/auth.json", "providers/**/threads.json"];

/** An absolute path as the docs write it in a rule: `//c/Users/me` on Windows, `//home/me` elsewhere. */
export function rootedPath(p: string, platform: NodeJS.Platform = process.platform): string {
  const abs = (platform === "win32" ? path.win32.resolve(p) : path.posix.resolve(p)).replace(/\\/g, "/").replace(/\/+$/, "");
  return platform === "win32" ? `/${abs.replace(/^([A-Za-z]):/, (_, d: string) => `/${d.toLowerCase()}`)}` : `/${abs}`;
}

/**
 * Read and Edit rules on a drive path (`Read(C:/work/**)`), given a second time in the form the
 * docs describe (`Read(//c/work/**)`), so they match whichever of the two Claude Code compares with.
 */
export function bothForms(rules: string[]): string[] {
  return rules.flatMap((r) => {
    const m = /^(Read|Edit)\(([A-Za-z]):\/(.*)\)$/.exec(r);
    return m ? [r, `${m[1]}(//${m[2]!.toLowerCase()}/${m[3]})`] : [r];
  });
}

export interface PrivatePlaces {
  /** Night Shift's own folder. */
  home?: string;
  /** This account's own folder, holding its sign-in. */
  account?: string;
  /** The folders the run is given; a rule that would shut one of them out is left off. */
  given: string[];
  userHome: string;
  platform?: NodeJS.Platform;
}

/** A rule on a path under a folder, in both forms on Windows (see `bothForms`). */
function readsOf(folder: string, entry: string, platform: NodeJS.Platform): string[] {
  const rules = [`Read(${rootedPath(folder, platform)}/${entry})`];
  if (platform === "win32") rules.push(`Read(${path.win32.resolve(folder).replace(/\\/g, "/").replace(/\/+$/, "")}/${entry})`);
  return rules;
}

/** The deny rules that keep sign-ins, keys and Night Shift's own records from a run's file tools. */
export function privateDenies(o: PrivatePlaces): string[] {
  const platform = o.platform ?? process.platform;
  const p = platform === "win32" ? path.win32 : path.posix;
  const fold = (s: string) => (platform === "win32" ? s.toLowerCase() : s);
  const within = (dir: string, child: string) => {
    const rel = p.relative(fold(dir), fold(child));
    return rel === "" || (!rel.startsWith("..") && !p.isAbsolute(rel));
  };
  const shutsOut = (base: string, entry: string) => entry.endsWith("/**") && !entry.includes("**/") && o.given.some((g) => within(p.join(base, entry.slice(0, -3)), g));
  const out: string[] = [];
  for (const e of CREDENTIALS) if (!shutsOut(o.userHome, e)) out.push(`Read(~/${e})`);
  if (o.home) for (const e of HOME) if (!shutsOut(o.home, e)) out.push(...readsOf(o.home, e, platform));
  if (o.account) for (const e of [".credentials.json", ".claude.json"]) out.push(...readsOf(o.account, e, platform));
  return out;
}

/** Options that make a git command that only reports write a file, read one outside the repo, or start a program. */
const GIT_OPTIONS: Record<string, string[]> = {
  diff: ["--output", "--no-index", "--ext-diff"],
  log: ["--output", "--ext-diff"],
  show: ["--output", "--ext-diff"],
  blame: ["--contents"],
};

/**
 * Deny rules for those options, for each git command the run is allowed by name. A run the owner
 * gave a wider shell (`Bash`, `Bash(git *)`), or that very option, is left as they set it.
 */
export function gitDenies(allowed: string[]): string[] {
  if (allowed.some((r) => /^Bash$|^Bash\(\s*\*|^Bash\(git(:\*| ?\*)/.test(r))) return [];
  const out: string[] = [];
  for (const [cmd, options] of Object.entries(GIT_OPTIONS)) {
    const own = allowed.filter((r) => new RegExp(`^Bash\\(git (-C .+ )?${cmd}\\b`).test(r));
    if (!own.length) continue;
    for (const o of options) {
      if (own.some((r) => r.includes(o))) continue;
      out.push(`Bash(git ${cmd} *${o}*)`);
      if (own.some((r) => r.startsWith("Bash(git -C "))) out.push(`Bash(git -C * ${cmd} *${o}*)`);
    }
  }
  return out;
}

/** Programs that only print or look, and can't be told to start another (so not `find`, `rg`, `sed`, `sort` or `env`). */
const PLAIN = new Set(
  "cd pwd ls dir cat head tail wc echo printf grep egrep fgrep cut tr diff cmp stat du df tree basename dirname realpath readlink date which where type test true false md5sum sha1sum sha256sum".split(" "),
);

/** `git`, any `-C <folder>` or `--no-pager`, then a command's name: not `*`, nor an option such as `-c` that can name a program to run. */
const NAMED_GIT = /^git(?: +(?:-C +(?:"[^"]*"|'[^']*'|[^\s"']+)|--no-pager))* +[a-z]/;

/**
 * Whether a run's shell rules let it start nothing but named git commands and plain programs that
 * only look. False with all of the shell or of git, or any other program: such a run can already
 * run code of its own.
 */
export function gitOnlyShell(allowed: string[]): boolean {
  return allowed.every((r) => {
    if (/^PowerShell\b/.test(r)) return false;
    if (!/^Bash\b/.test(r)) return true;
    const body = /^Bash\(([\s\S]*)\)$/.exec(r)?.[1]?.trim();
    if (!body || /[;&|`$<>\n]/.test(body)) return false;
    return NAMED_GIT.test(body) || PLAIN.has(/^([a-z0-9]+)(?=$| |:\*$)/.exec(body)?.[1] ?? "");
  });
}

/**
 * Settings that keep git from starting programs that are files in the repo: hooks (`core.hooksPath`
 * may name a folder in it, as husky's does) and a file system monitor. The hooks folder is one under
 * a file, as for Night Shift's own git commands (src/github/exec.ts), so nobody can ever make it.
 */
const NO_REPO_PROGRAMS = [
  ["core.hooksPath", path.join(process.execPath, "no-hooks").replaceAll("\\", "/")],
  ["core.fsmonitor", "false"],
] as const;

/** Those settings as variables, for every git command of a run. They go after any `env` already has, as git's last one wins. */
export function noRepoPrograms(env: NodeJS.ProcessEnv): Record<string, string> {
  const given = Object.entries(env).find(([k]) => (process.platform === "win32" ? k.toUpperCase() : k) === "GIT_CONFIG_COUNT")?.[1]?.trim() ?? "";
  const first = /^\d+$/.test(given) ? Number(given) : 0;
  const out: Record<string, string> = { GIT_CONFIG_COUNT: String(first + NO_REPO_PROGRAMS.length) };
  NO_REPO_PROGRAMS.forEach(([k, v], i) => {
    out[`GIT_CONFIG_KEY_${first + i}`] = k;
    out[`GIT_CONFIG_VALUE_${first + i}`] = v;
  });
  return out;
}
