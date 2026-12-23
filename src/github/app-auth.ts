import { createPrivateKey, createSign, type KeyObject } from "node:crypto";
import { GitHubError } from "./client.js";

/**
 * Signing in as a GitHub App: the app's private key signs a short JWT (RS256), which buys an
 * installation token for the account the app is installed on. Installation tokens last an hour and
 * reach only the repos and permissions the installation grants; they're renewed five minutes before
 * they run out. Work done with them shows as the app's bot (`<slug>[bot]`), not as you.
 */

export interface AppAuthOptions {
  appId: string;
  /** The app's private key (PEM). Line breaks lost in pasting are put back. */
  privateKey: string;
  /** The installation to act as. Without it, it's found from the repos (or the app's only one). */
  installationId?: string;
  /** Repos (owner/name) used to find the installation. */
  repos?: string[];
  apiBase?: string;
  fetch?: typeof fetch;
  now?: () => number;
}

/** Puts a PEM key back together when pasting into a one-line field lost its line breaks. */
export function normalisePem(pem: string): string {
  const s = pem.trim().replace(/\\n/g, "\n");
  const m = /^-----BEGIN ([A-Z ]+)-----([\s\S]*?)-----END \1-----$/.exec(s);
  if (!m) throw new GitHubError("The GitHub App private key isn't a PEM key (it starts with -----BEGIN RSA PRIVATE KEY-----)", 400);
  const body = m[2]!.replace(/\s+/g, "");
  return `-----BEGIN ${m[1]}-----\n${body.match(/.{1,64}/g)!.join("\n")}\n-----END ${m[1]}-----\n`;
}

const b64url = (b: Buffer | string) => Buffer.from(b).toString("base64url");

/** A JWT for the app: issued a minute ago (clock drift), valid for nine minutes (GitHub allows ten). */
export function appJwt(appId: string, key: KeyObject, nowMs: number): string {
  const now = Math.floor(nowMs / 1000);
  const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const body = b64url(JSON.stringify({ iat: now - 60, exp: now + 540, iss: appId }));
  const sig = createSign("RSA-SHA256").update(`${head}.${body}`).sign(key);
  return `${head}.${body}.${b64url(sig)}`;
}

export class AppTokens {
  private readonly key: KeyObject;
  private readonly apiBase: string;
  private readonly doFetch: typeof fetch;
  private readonly now: () => number;
  private installation: string | undefined;
  private current: { token: string; expires: number } | null = null;
  private pending: Promise<string> | null = null;
  private slug: Promise<string> | null = null;
  private found: Promise<string> | null = null;

  constructor(private readonly o: AppAuthOptions) {
    if (!/^\d+$/.test(String(o.appId ?? "").trim())) throw new GitHubError("The GitHub App id is a number (the app's settings page shows it as App ID)", 400);
    try {
      this.key = createPrivateKey(normalisePem(o.privateKey));
    } catch (e) {
      throw e instanceof GitHubError ? e : new GitHubError(`The GitHub App private key can't be read: ${(e as Error).message}`, 400);
    }
    this.apiBase = o.apiBase ?? "https://api.github.com";
    this.doFetch = o.fetch ?? fetch;
    this.now = o.now ?? Date.now;
    this.installation = o.installationId?.trim() || undefined;
  }

  /** A valid installation token, renewed when it has less than five minutes left. */
  token(): Promise<string> {
    if (this.current && this.current.expires - this.now() > 5 * 60_000) return Promise.resolve(this.current.token);
    this.pending ??= this.fetchToken().finally(() => (this.pending = null));
    return this.pending;
  }

  /** Drops the token so the next call gets a new one (after GitHub refused it). */
  invalidate() {
    this.current = null;
  }

  /** The app's bot login, `<slug>[bot]`: who its comments and PRs show as. */
  botLogin(): Promise<string> {
    this.slug ??= this.asApp<{ slug: string }>("GET", "/app").then((a) => `${a.slug}[bot]`);
    this.slug.catch(() => (this.slug = null));
    return this.slug;
  }

  private async asApp<T>(method: string, path: string): Promise<T> {
    const res = await this.doFetch(`${this.apiBase}${path}`, {
      method,
      headers: { authorization: `Bearer ${appJwt(String(this.o.appId).trim(), this.key, this.now())}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "night-shift" },
      signal: AbortSignal.timeout(60_000),
    }).catch((e) => {
      // 503: signing in comes before the call itself, so nothing was done yet.
      if ((e as Error)?.name === "TimeoutError") throw new GitHubError("GitHub App sign-in got no answer within 60 seconds", 503);
      throw e;
    });
    if (!res.ok) {
      let detail = "";
      try {
        detail = ((await res.json()) as { message?: string }).message ?? "";
      } catch {}
      const why = res.status === 401 ? "the app id or private key is wrong" : res.status === 404 ? "not found (is the app installed there?)" : `HTTP ${res.status}`;
      throw new GitHubError(`GitHub App sign-in failed for ${method} ${path}: ${why}${detail ? ` (${detail.slice(0, 160)})` : ""}`, res.status);
    }
    return (await res.json()) as T;
  }

  /** The installation this app acts as: the one given, or found from the repos (once). */
  installationId(): Promise<string> {
    this.found ??= this.installation ? Promise.resolve(this.installation) : this.findInstallation().then((id) => (this.installation = id));
    this.found.catch(() => (this.found = null));
    return this.found;
  }

  private async findInstallation(): Promise<string> {
    for (const repo of this.o.repos ?? []) {
      try {
        return String((await this.asApp<{ id: number }>("GET", `/repos/${repo}/installation`)).id);
      } catch (e) {
        if ((e as GitHubError).status !== 404) throw e;
      }
    }
    const all = await this.asApp<{ id: number; account?: { login?: string } }[]>("GET", "/app/installations");
    if (all.length === 1) return String(all[0]!.id);
    if (!all.length) throw new GitHubError("The GitHub App isn't installed anywhere yet: install it on the account that owns your repos", 404);
    throw new GitHubError(`The GitHub App is installed on ${all.length} accounts (${all.map((i) => i.account?.login ?? i.id).join(", ")}): set the installation id, or add a repo it's installed on`, 400);
  }

  private async fetchToken(): Promise<string> {
    await this.installationId();
    const r = await this.asApp<{ token: string; expires_at: string }>("POST", `/app/installations/${this.installation}/access_tokens`);
    const expires = Date.parse(r.expires_at);
    this.current = { token: r.token, expires: Number.isFinite(expires) ? expires : this.now() + 60 * 60_000 };
    return r.token;
  }
}
