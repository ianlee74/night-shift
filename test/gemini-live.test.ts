import { z } from "zod";
import { describe, expect, it } from "vitest";
import gemini from "../src/providers/gemini.js";
import type { ProviderImpl } from "../src/sdk/index.js";

/**
 * The Google Gemini provider against the real API. Costs a little, so it runs only when given a key
 * and a model (and an image model, to try images too):
 *   GEMINI_LIVE_KEY=… GEMINI_LIVE_MODEL=… [GEMINI_LIVE_IMAGE_MODEL=…] npx vitest run test/gemini-live.test.ts
 */
const key = process.env.GEMINI_LIVE_KEY;
const model = process.env.GEMINI_LIVE_MODEL;
const imageModel = process.env.GEMINI_LIVE_IMAGE_MODEL;
const make = async () => (await gemini.create({ id: "g", name: "Gemini", config: gemini.configSchema!(z).parse({}), secret: async () => key, log: console.log } as any)) as ProviderImpl;

describe.skipIf(!key || !model)("Google Gemini provider, live", () => {
  it("lists models and answers with a schema that uses every shape", async () => {
    const p = await make();
    const ids = (await p.listModels!()).map((m) => m.id);
    expect(ids).toContain(model);
    const schema = z.object({ capital: z.string().min(2), kind: z.enum(["city", "river"]), letters: z.number().int().min(1).max(50), tags: z.array(z.string()).max(3), note: z.string().nullable(), extra: z.record(z.string(), z.string()).optional() });
    const r = await p.ask({ prompt: "What is the capital of France?", system: "Answer about the city.", jsonSchema: z.toJSONSchema(schema), model });
    expect(schema.parse(r.value)).toMatchObject({ capital: "Paris", kind: "city" });
    // Calls are priced by the model that answered, so it has to be one that's listed.
    expect(ids).toContain(r.model);
    expect(r.usage!.inputTokens).toBeGreaterThan(0);
  });

  it.skipIf(!imageModel)("makes an image", async () => {
    const r = await (await make()).generateImage!({ prompt: "A plain red circle on white", size: "1024x1024", format: "png", model: imageModel });
    expect(r.images[0]!.base64.length).toBeGreaterThan(100);
    expect(r.images[0]!.mime).toMatch(/^image\//);
  });
});
