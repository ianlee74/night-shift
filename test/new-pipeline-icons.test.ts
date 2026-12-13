import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BlankIcon, CopyIcon, ImportIcon, SampleIcon } from "../src/renderer/icons.js";

describe("start tile icons", () => {
  for (const [name, Icon] of Object.entries({ SampleIcon, BlankIcon, CopyIcon, ImportIcon })) {
    it(`${name} is a decorative 40px outline svg`, () => {
      const html = renderToStaticMarkup(createElement(Icon, { size: 40 }));
      expect(html).toContain("<svg");
      expect(html).toContain('aria-hidden="true"');
      expect(html).toContain('stroke="currentColor"');
      expect(html).toContain('width="40"');
      expect(html).toContain('viewBox="0 0 24 24"');
    });
  }
});
