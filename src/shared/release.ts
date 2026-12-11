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
