import { inkOn, sdlcDiagram, sdlcLabels, type SdlcDoc } from "./sdlc-diagram.js";

/**
 * Drawings that go with a sample's or group's documentation, shown above it in the app and on the
 * website. Each is drawn from the sample files, so it follows them. To add one, write its drawing and
 * list it here under the sample's or group's id.
 */
export interface SampleDiagram {
  title: string;
  caption: string;
  /** The drawing as an `<svg>` string, from the parsed files of the sample, or of the group's samples. */
  draw(docs: unknown[]): string;
  /** The labels it shows, which the documentation's tables show as pills in the same colors. */
  labels?(docs: unknown[]): LabelPills;
}

/** How to show each label as a pill, by name: its color and the ink that reads on it. */
export type LabelPills = Map<string, { background: string; color: string }>;

export const SAMPLE_DIAGRAMS: Record<string, SampleDiagram> = {
  sdlc: {
    title: "The whole process",
    caption: "A filled label with + is added at that step; a dashed one with − is removed.",
    draw: (docs) => sdlcDiagram(docs as SdlcDoc[]),
    labels: (docs) => new Map([...sdlcLabels(docs as SdlcDoc[])].map(([name, hex]) => [name, { background: `#${hex}`, color: inkOn(hex) }])),
  },
};
