import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import anthropic from "../src/providers/anthropic.js";
import claudeCode from "../src/providers/claude-code.js";
import type { ProviderImpl } from "../src/sdk/index.js";

/** Against the real Claude Code on this computer. Opt in with CLAUDE_LIVE=1; it uses no quota. */
describe.skipIf(!process.env.CLAUDE_LIVE)("Claude Code, live", () => {
  it("answers the initialize handshake with a model list", async () => {
    const p = (await claudeCode.create({ id: "cc", name: "CC", config: claudeCode.configSchema!(z).parse({}), secret: async () => undefined, log: console.log, z } as any)) as ProviderImpl;
    const models = await p.listModels!();
    expect(models.length).toBeGreaterThan(0);
  }, 90_000);

  it("reports a bad API key as signed out on an agent run", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-live-"));
    const p = (await anthropic.create({ id: "a", name: "Anthropic", config: anthropic.configSchema!(z).parse({ model: "claude-haiku-4-5" }), secret: async () => "sk-ant-invalid", log: console.log, z, dataDir: dir } as any)) as ProviderImpl;
    const err = await p
      .run!({ prompt: "say hi", cwd: dir, sessionId: crypto.randomUUID(), resume: false, tools: [], allowedTools: [], mcpServers: {}, transcriptPath: path.join(dir, "t.jsonl"), dryRun: false, signal: new AbortController().signal, onEvent: () => {} } as any)
      .catch((e) => e);
    expect(err).toMatchObject({ code: "signed_out" });
  }, 120_000);
});
