import { sdlcDiagram, type SdlcDoc } from "./sdlc-diagram.js";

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
}

export const SAMPLE_DIAGRAMS: Record<string, SampleDiagram> = {
  sdlc: {
    title: "The whole process",
    caption: "A filled label with + is added at that step; a dashed one with − is removed.",
    draw: (docs) => sdlcDiagram(docs as SdlcDoc[]),
  },
};
