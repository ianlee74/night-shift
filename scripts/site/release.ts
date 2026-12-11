import { REPO_URL } from "./html.js";

/** The latest release, for the Download button. */
export interface Release {
  /** `v2.0.0`, or "" when unknown. */
  tag: string;
  version: string;
  /** The installer's file name, or "" when unknown. */
  file: string;
  /** The installer's download URL, or the Releases page when unknown. */
  url: string;
  notes: string;
  date: string;
}

export const LATEST_URL = `${REPO_URL}/releases/latest`;

export const NO_RELEASE: Release = { tag: "", version: "", file: "", url: LATEST_URL, notes: LATEST_URL, date: "" };

/** Reads the GitHub API's answer for the latest release; falls back when it has no installer. */
export function fromApi(j: any): Release {
  const asset = Array.isArray(j?.assets) ? j.assets.find((a: any) => typeof a?.name === "string" && /\.exe$/i.test(a.name) && typeof a.browser_download_url === "string") : undefined;
  if (!j || typeof j.tag_name !== "string" || !asset) return NO_RELEASE;
  return { tag: j.tag_name, version: j.tag_name.replace(/^v/, ""), file: asset.name, url: asset.browser_download_url, notes: typeof j.html_url === "string" ? j.html_url : LATEST_URL, date: typeof j.published_at === "string" ? j.published_at.slice(0, 10) : "" };
}

/** Asks GitHub for the latest release (with GITHUB_TOKEN when set). Never throws: any failure is the fallback. */
export async function latestRelease(fetcher: typeof fetch = fetch, token = process.env.GITHUB_TOKEN): Promise<Release> {
  try {
    const res = await fetcher("https://api.github.com/repos/ianlee74/night-shift/releases/latest", {
      headers: { accept: "application/vnd.github+json", "user-agent": "night-shift-site-build", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return NO_RELEASE;
    return fromApi(await res.json());
  } catch {
    return NO_RELEASE;
  }
}
