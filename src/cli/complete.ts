/**
 * PowerShell tab completion. `ns completion powershell` prints a script that registers a completer;
 * the completer runs `ns __complete cur=<word> <words typed before it>…`, which prints one candidate
 * per line: command words from the help text, and ids from the running app.
 */

/** Config kinds whose ids complete after `<kind> <subcommand>`. */
const ID_KINDS = ["pipeline", "preset", "connector", "provider", "project"] as const;
/** Subcommands that take something other than an id. */
const NO_ID = new Set(["list", "put", "add", "import", "presets", "create"]);

/** Next words after each typed prefix (joined by spaces; "" is the start), from the help text. */
export function commandTree(help: string): Map<string, Set<string>> {
  const tree = new Map<string, Set<string>>();
  const add = (prefix: string, word: string) => {
    if (!tree.has(prefix)) tree.set(prefix, new Set());
    tree.get(prefix)!.add(word);
  };
  for (const raw of help.split("\n")) {
    if (!/^ {2}\S/.test(raw)) continue;
    const usage = raw.trim().split(/\s{2,}/)[0]!;
    for (const alt of usage.split(" | ")) {
      let prefixes = [""];
      for (const tok of alt.trim().split(/\s+/)) {
        if (!/^[a-z][a-z0-9|-]*$/.test(tok)) break;
        const words = tok.split("|");
        const next: string[] = [];
        for (const p of prefixes)
          for (const w of words) {
            add(p, w);
            next.push(p ? `${p} ${w}` : w);
          }
        prefixes = next;
      }
    }
  }
  return tree;
}

/** What kind of id the next word is, if any: a config kind, or "work". */
export function idKind(words: string[]): (typeof ID_KINDS)[number] | "work" | null {
  // `run` takes any number of pipeline ids.
  if (words[0] === "run") return "pipeline";
  if (words.length !== 2 || NO_ID.has(words[1]!)) return null;
  if ((ID_KINDS as readonly string[]).includes(words[0]!)) return words[0] as (typeof ID_KINDS)[number];
  if (words[0] === "work") return "work";
  return null;
}

/** Candidates for `cur` after `words`; `ids` fetches ids of a kind (empty when the app isn't up). */
export async function complete(help: string, words: string[], cur: string, ids: (kind: string) => Promise<string[]>): Promise<string[]> {
  const typed = words.filter((w) => !w.startsWith("-"));
  const out = new Set<string>(commandTree(help).get(typed.join(" ")) ?? []);
  const kind = idKind(typed);
  if (kind) for (const id of await ids(kind).catch(() => [])) out.add(id);
  out.delete("mcp-bridge"); // internal
  return [...out].filter((w) => w.toLowerCase().startsWith(cur.toLowerCase())).sort();
}

export const POWERSHELL_SCRIPT = `# Night Shift tab completion for PowerShell. Add to your profile with:
#   ns completion powershell | Out-String | Invoke-Expression
Register-ArgumentCompleter -Native -CommandName ns -ScriptBlock {
  param($wordToComplete, $commandAst, $cursorPosition)
  # The words before the one being completed (it ends at the cursor; a finished word ends before it).
  $words = @($commandAst.CommandElements | Select-Object -Skip 1 | Where-Object { $_.Extent.EndOffset -lt $cursorPosition } | ForEach-Object { $_.ToString() })
  & ns __complete "cur=$wordToComplete" @words 2>$null | ForEach-Object {
    [System.Management.Automation.CompletionResult]::new($_, $_, 'ParameterValue', $_)
  }
}
`;
