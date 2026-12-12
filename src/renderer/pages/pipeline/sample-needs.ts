import type { SampleInfo, SampleInput } from "../../../shared/samples.js";

/** One of a sample's needs, with a mark: true = met, false = not met, null = nothing to check. */
export interface NeedChip {
  text: string;
  met: boolean | null;
}

/**
 * A sample's needs as chips. Each "… connection" need pairs with the sample's connection inputs in
 * order, one input per need, and is met when any enabled connection fits that input.
 */
export function sampleChips(
  s: Pick<SampleInfo, "needs" | "inputs">,
  ctx: { hasProvider: boolean; connections: { type: string }[]; fits(i: SampleInput, c: { type: string }): boolean },
): NeedChip[] {
  const conn = s.inputs.filter((i) => i.kind === "connection");
  let k = 0;
  return s.needs.map((text): NeedChip => {
    if (text === "An AI provider") return { text, met: ctx.hasProvider };
    if (text.endsWith(" connection")) {
      const i = conn[k++];
      return { text, met: i ? ctx.connections.some((c) => ctx.fits(i, c)) : null };
    }
    return { text, met: null };
  });
}
