const PART = "(0|[1-9]\\d*)";
const PLAIN = new RegExp(`^v${PART}\\.${PART}\\.${PART}$`);
const SUFFIXED = new RegExp(`^v${PART}\\.${PART}\\.${PART}[-+].+$`);

/**
 * The notes under `## [version]` in a Keep a Changelog file (heading with or without ` - date`),
 * up to the next `## [`, trimmed. Null when there is no such heading; "" when it's empty.
 */
export function changelogSection(text: string, version: string): string | null {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const start = lines.findIndex((l) => {
    const m = /^##\s*\[([^\]]+)\]\s*(?:[-–—]\s*\S.*)?$/.exec(l.trim());
    return m !== null && m[1] === version;
  });
  if (start < 0) return null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^##\s*\[/.test(lines[i]!)) {
      end = i;
      break;
    }
  }
  return lines.slice(start + 1, end).join("\n").trim();
}

const PLAIN_VERSION = new RegExp(`^${PART}\\.${PART}\\.${PART}$`);

function parts(v: string): [number, number, number] {
  const m = PLAIN_VERSION.exec(v);
  if (!m) throw new Error(`Not a plain X.Y.Z version: ${v}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

/** Orders two plain X.Y.Z versions. Throws on anything else. */
export function compareVersions(a: string, b: string): -1 | 0 | 1 {
  const x = parts(a);
  const y = parts(b);
  for (let i = 0; i < 3; i++) {
    if (x[i]! < y[i]!) return -1;
    if (x[i]! > y[i]!) return 1;
  }
  return 0;
}

/** The next plain version: minor and major reset the lower parts. */
export function nextVersion(v: string, part: "patch" | "minor" | "major"): string {
  const [major, minor, patch] = parts(v);
  if (part === "major") return `${major + 1}.0.0`;
  if (part === "minor") return `${major}.${minor + 1}.0`;
  return `${major}.${minor}.${patch + 1}`;
}

export type BumpDecision = { kind: "bump" } | { kind: "skip"; why: string } | { kind: "error"; message: string };

/** Whether a push to main gets an automatic patch bump, from the package.json version before and after it. */
export function bumpDecision(before: string | null, after: string): BumpDecision {
  if (!PLAIN_VERSION.test(after)) return { kind: "error", message: "package.json version must be plain X.Y.Z on main." };
  if (before === null || !PLAIN_VERSION.test(before)) return { kind: "skip", why: "no previous version" };
  const c = compareVersions(after, before);
  if (c === 0) return { kind: "bump" };
  if (c > 0) return { kind: "skip", why: "version already raised in this push" };
  return {
    kind: "error",
    message: `package.json went from ${before} to ${after}. Versions must only go up (updater, winget).`,
  };
}

/** Renames `## [Unreleased]` to `## [version] - date` and adds an empty Unreleased above it. */
export function prepareChangelog(text: string, version: string, date: string): { text: string } | { problem: string } {
  const notes = changelogSection(text, "Unreleased");
  if (notes === null) return { problem: "CHANGELOG.md has no `## [Unreleased]` section." };
  if (!notes) return { problem: "The `## [Unreleased]` section of CHANGELOG.md is empty." };
  const nl = text.includes("\r\n") ? "\r\n" : "\n";
  let done = false;
  const out = text.split(/\r?\n/).map((l) => {
    if (!done && /^##\s*\[Unreleased\]\s*$/.test(l.trim())) {
      done = true;
      return `## [Unreleased]${nl}${nl}## [${version}] - ${date}`;
    }
    return l;
  });
  return { text: out.join(nl) };
}

/** The first `## [X.Y.Z]` heading in a changelog (ignoring Unreleased), or null. */
export function latestReleasedVersion(text: string): string | null {
  for (const l of text.split(/\r?\n/)) {
    const m = /^##\s*\[([^\]]+)\]/.exec(l.trim());
    if (m && PLAIN_VERSION.test(m[1]!)) return m[1]!;
  }
  return null;
}

/** Why `v` can't be a test-feed version (plain X.Y.Z only), or null when it can. */
export function plainVersionProblem(v: string): string | null {
  return new RegExp(`^${PART}\\.${PART}\\.${PART}$`).test(v) ? null : "The version must be plain X.Y.Z, like 1.99.0.";
}

/** Why `tag` can't release `version`, or null when it can. */
export function releaseTagProblem(tag: string, version: string): string | null {
  if (!PLAIN.test(tag)) {
    return SUFFIXED.test(tag) ? "Prerelease tags aren't released yet: use vX.Y.Z." : "Release tags look like v1.2.3.";
  }
  if (tag.slice(1) !== version) {
    return `Tag ${tag} doesn't match package.json version ${version}. Bump package.json and tag that commit.`;
  }
  return null;
}
