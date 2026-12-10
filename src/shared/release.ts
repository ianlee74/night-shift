const PART = "(0|[1-9]\\d*)";
const PLAIN = new RegExp(`^v${PART}\\.${PART}\\.${PART}$`);
const SUFFIXED = new RegExp(`^v${PART}\\.${PART}\\.${PART}[-+].+$`);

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
