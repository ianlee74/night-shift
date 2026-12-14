const PART = "(0|[1-9]\\d*)";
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

/** Why `v` can't be a test-feed version (plain X.Y.Z only), or null when it can. */
export function plainVersionProblem(v: string): string | null {
  return PLAIN_VERSION.test(v) ? null : "The version must be plain X.Y.Z, like 1.99.0.";
}

// ---- Automatic releases (.github/workflows/release-now.yml and publish.yml) ----

export const RELEASE_LEVELS = ["none", "patch", "minor", "major"] as const;
export type ReleaseLevel = (typeof RELEASE_LEVELS)[number];

/** One change merged to main since the last release: a pull request, or a commit pushed without one. */
export interface ReleaseChange {
  title: string;
  body?: string;
  labels?: string[];
}

/**
 * How much a change raises the version. A `release:none|patch|minor|major` label decides; without
 * one, a conventional-commit title does (`feat:` minor, `!` or `BREAKING CHANGE:` major,
 * `docs:`/`chore:`/`test:`/`ci:`/`build:` none); anything else is a patch.
 */
export function releaseLevel({ title, body = "", labels = [] }: ReleaseChange): ReleaseLevel {
  const overrides = RELEASE_LEVELS.filter((l) => labels.includes(`release:${l}`));
  if (overrides.length > 1) throw new Error(`Conflicting release labels on "${title}"`);
  if (overrides.length) return overrides[0]!;
  const m = /^([a-z]+)(?:\([^)]+\))?(!)?:\s/i.exec(title);
  if (m?.[2] || /^BREAKING[ -]CHANGE:/m.test(body)) return "major";
  switch (m?.[1]!.toLowerCase()) {
    case "feat":
      return "minor";
    case "docs":
    case "chore":
    case "test":
    case "ci":
    case "build":
      return "none";
    default:
      return "patch";
  }
}

/** The version to release after `tag` (`vX.Y.Z`, the latest release) for these changes, or "" for none. */
export function plannedVersion(tag: string, changes: ReleaseChange[]): string {
  const m = /^v(.+)$/.exec(tag);
  if (!m || plainVersionProblem(m[1]!)) throw new Error(`Expected a published vX.Y.Z release, got "${tag}"`);
  const bump = changes.reduce((highest, c) => Math.max(highest, RELEASE_LEVELS.indexOf(releaseLevel(c))), 0);
  return bump === 0 ? "" : nextVersion(m[1]!, RELEASE_LEVELS[bump] as "patch" | "minor" | "major");
}

export interface PullRequestRef {
  number: number;
  title: string;
  body: string | null;
  merged_at: string | null;
  base: { ref: string };
  labels: { name: string }[];
}

/** The changes in these commits: each merged pull request into main once, else the commit itself. */
export function collectChanges(
  commits: { sha: string; message: string }[],
  pullsFor: (commit: { sha: string; message: string }) => PullRequestRef[],
): ReleaseChange[] {
  const changes = new Map<string | number, ReleaseChange>();
  for (const commit of commits) {
    const pr = pullsFor(commit).find((p) => p.merged_at && p.base.ref === "main");
    if (pr) {
      changes.set(pr.number, { title: pr.title, body: pr.body ?? "", labels: pr.labels.map((l) => l.name) });
    } else {
      const [title = "", ...body] = commit.message.split("\n");
      changes.set(commit.sha, { title, body: body.join("\n") });
    }
  }
  return [...changes.values()];
}

/** The candidate build's artifact: `night-shift-installer-<version>`. */
export const CANDIDATE_PREFIX = "night-shift-installer-";

/**
 * The version a finished Release now run built, or "" when it built none or main has moved on
 * since (a newer run will release that). Throws if the run's artifacts don't add up.
 */
export function candidateVersion(source: string, head: string, artifacts: { name: string; expired?: boolean }[]): string {
  if (source !== head) return "";
  const builds = artifacts.filter((a) => !a.expired && a.name.startsWith(CANDIDATE_PREFIX));
  if (!builds.length) return "";
  if (builds.length !== 1) throw new Error(`Expected one installer artifact, found ${builds.length}`);
  const version = builds[0]!.name.slice(CANDIDATE_PREFIX.length);
  if (plainVersionProblem(version)) throw new Error(`The installer artifact has no plain version: ${builds[0]!.name}`);
  return version;
}

/** Why the downloaded installer files can't be released as `version`, or null when they can. */
export function candidateAssetsProblem(version: string, files: string[], latestYml: string): string | null {
  const lines = latestYml.split(/\r?\n/);
  if (!lines.includes(`version: ${version}`)) return `latest.yml isn't for ${version}`;
  const path = lines.find((l) => l.startsWith("path: "))?.slice(6).trim().replace(/^["']|["']$/g, "");
  if (!path) return "latest.yml has no path: line";
  if (!path.includes(version) || !path.endsWith(".exe")) return `latest.yml names ${path}, not a ${version} installer`;
  for (const f of [path, `${path}.blockmap`]) if (!files.includes(f)) return `Missing ${f}`;
  const urls = lines.filter((l) => l.trim().startsWith("- url: ")).map((l) => l.trim().slice(7).trim());
  if (!urls.length || urls.some((u) => !files.includes(u))) return "latest.yml names a download that isn't there";
  return null;
}
