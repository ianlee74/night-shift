import { describe, expect, test } from "vitest";
import { z } from "zod";
import gh from "../../src/connectors/github.js";
import { applies, type JsonSchema } from "../../src/shared/form.js";
import { appsSettingsUrl, githubWebBase, looksLikePem, newAppUrl } from "../../src/shared/github-app-setup.js";

describe("making a GitHub App from the setup walkthrough", () => {
  test("opens GitHub's new-app form with the name, permissions and no webhook filled in", () => {
    const u = new URL(newAppUrl({ name: "Night Shift Bot" }));
    expect(u.origin + u.pathname).toBe("https://github.com/settings/apps/new");
    const p = Object.fromEntries(u.searchParams);
    expect(p).toMatchObject({ name: "Night Shift Bot", public: "false", webhook_active: "false", issues: "write", pull_requests: "write", contents: "write", metadata: "read" });
    expect(p.url).toBe("https://github.com");
  });

  test("an organization's app is made under the organization", () => {
    expect(newAppUrl({ name: "x", org: "acme" })).toMatch(/^https:\/\/github\.com\/organizations\/acme\/settings\/apps\/new\?/);
    expect(appsSettingsUrl({ org: "acme" })).toBe("https://github.com/organizations/acme/settings/apps");
    expect(appsSettingsUrl({})).toBe("https://github.com/settings/apps");
  });

  test("GitHub Enterprise uses the server's own website", () => {
    expect(githubWebBase("https://github.example.com/api/v3")).toBe("https://github.example.com");
    expect(githubWebBase("https://api.github.com")).toBe("https://github.com");
    expect(githubWebBase(undefined)).toBe("https://github.com");
    expect(newAppUrl({ name: "x", apiBase: "https://ghe.acme.io/api/v3/" })).toMatch(/^https:\/\/ghe\.acme\.io\/settings\/apps\/new\?/);
  });

  test("a picked file must be a private key", () => {
    expect(looksLikePem("-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----")).toBe(true);
    expect(looksLikePem("hello")).toBe(false);
  });
});

describe("GitHub settings show only what the chosen sign-in uses", () => {
  const schema = z.toJSONSchema(gh.configSchema!(z), { io: "input", unrepresentable: "any" }) as JsonSchema;
  const shown = (config: Record<string, unknown>) => Object.entries(schema.properties!).filter(([, f]) => applies(f.showWhen, config, schema)).map(([k]) => k);
  const secrets = (config: Record<string, unknown>) => gh.secrets!.filter((n) => applies(gh.secretWhen?.[n], config, schema));

  test("the GitHub CLI's sign-in (the default) needs no App settings and no secrets", () => {
    expect(shown({})).not.toContain("appId");
    expect(shown({})).not.toContain("installationId");
    expect(secrets({})).toEqual([]);
  });

  test("a saved token shows only the token secret", () => {
    expect(shown({ token: "secret" })).not.toContain("appId");
    expect(secrets({ token: "secret" })).toEqual(["token"]);
  });

  test("a GitHub App shows its App ID, installation and key", () => {
    expect(shown({ token: "app" })).toEqual(expect.arrayContaining(["appId", "installationId", "repos", "apiBase", "mergeMethod"]));
    expect(secrets({ token: "app" })).toEqual(["appKey"]);
  });
});
