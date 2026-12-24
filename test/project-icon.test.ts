import { DatabaseSync } from "node:sqlite";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { ICON_MAX_BYTES, IconError, iconExt, iconFromInput, iconOf, sniffImage, toDataUrl } from "../src/core/project-icon.js";
import { MIGRATIONS, Store } from "../src/core/store.js";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
const JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0]);
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50]);

describe("project icons", () => {
  it("sniffs PNG, JPEG and WebP, and refuses GIF", () => {
    expect(sniffImage(PNG)).toBe("image/png");
    expect(sniffImage(JPG)).toBe("image/jpeg");
    expect(sniffImage(WEBP)).toBe("image/webp");
    expect(sniffImage(new Uint8Array(Buffer.from("GIF89a...")))).toBeNull();
    expect(() => iconOf(new Uint8Array(Buffer.from("GIF89a...")))).toThrow("An icon must be a PNG, JPEG, WebP or SVG image.");
  });

  it("refuses more than 256 KB", () => {
    const big = new Uint8Array(ICON_MAX_BYTES + 1);
    big.set(PNG);
    expect(() => iconOf(big)).toThrow(/the most is 256 KB/);
    expect(() => iconOf(big)).toThrow(IconError);
  });

  it("takes bare base64 or a data URL, and ignores the declared type", () => {
    const b64 = Buffer.from(PNG).toString("base64");
    expect(iconFromInput(b64).mime).toBe("image/png");
    expect(iconFromInput(`data:image/jpeg;base64,${b64}`).mime).toBe("image/png");
    expect(toDataUrl({ mime: "image/png", bytes: PNG })).toBe(`data:image/png;base64,${b64}`);
    expect([iconExt("image/png"), iconExt("image/jpeg"), iconExt("image/webp"), iconExt("image/svg+xml")]).toEqual(["png", "jpg", "webp", "svg"]);
  });

  describe("SVG", () => {
    const NS = 'xmlns="http://www.w3.org/2000/svg"';
    const utf8 = (text: string) => new Uint8Array(Buffer.from(text));
    const refusal = (bytes: Uint8Array) => {
      try {
        iconOf(bytes);
      } catch (err) {
        if (err instanceof IconError) return `${err.code}: ${err.message}`;
        throw err;
      }
      return "accepted";
    };

    it("is recognised by its first tag, whatever comes before it", () => {
      expect(sniffImage(utf8(`<svg ${NS}/>`))).toBe("image/svg+xml");
      expect(sniffImage(utf8(`\uFEFF<?xml version="1.0"?>\n<!-- <html> -->\n<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "x.dtd">\n<svg ${NS}/>`))).toBe("image/svg+xml");
      expect(sniffImage(utf8("<svg><g>"))).toBe("image/svg+xml");
      for (const other of ["GIF89a...", `<!doctype html><html><body><svg ${NS}/></body></html>`, "<note><svg/></note>", `text <svg ${NS}/>`, "<svgs/>", "<!-- <svg/>", ""]) expect(sniffImage(utf8(other)), other).toBeNull();
      expect(sniffImage(new Uint8Array(gzipSync(`<svg ${NS}/>`)))).toBeNull();
    });

    it("is kept as it is", () => {
      const ok: Record<string, string> = {
        "viewBox only": `<svg ${NS} viewBox="0 0 10 10"><path d="M0 0h1"/></svg>`,
        "24×24": `<svg ${NS} width="24" height="24"/>`,
        "prefixed root": '<svg:svg xmlns:svg="http://www.w3.org/2000/svg"><svg:g/></svg:svg>',
        "plain doctype": `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd"><svg ${NS}/>`,
        "ASCII that says iso-8859-1": `<?xml version="1.0" encoding="iso-8859-1"?><svg ${NS}/>`,
        "external image": `<svg ${NS}><image href="https://example.com/a.png"/></svg>`,
        "other namespaces": `<svg ${NS} xmlns:onyx="urn:x"><onyx:a onyx:b="1"/><text>é</text></svg>`,
        "an attribute over 64 KB": `<svg ${NS}><image href="data:image/png;base64,${"A".repeat(100_000)}"/></svg>`,
      };
      for (const [name, text] of Object.entries(ok)) {
        expect(refusal(utf8(text)), name).toBe("accepted");
        expect(iconOf(utf8(text)), name).toEqual({ mime: "image/svg+xml", bytes: utf8(text) });
      }
      expect(toDataUrl(iconOf(utf8(ok["24×24"]!)))).toMatch(/^data:image\/svg\+xml;base64,/);
    });

    it("is refused with what is wrong with it", () => {
      const encoding = "svg: The SVG isn't saved as UTF-8. Save it as UTF-8 and try again.";
      const text = `<?xml version="1.0" encoding="utf-16"?><svg ${NS}/>`;
      expect(refusal(new Uint8Array(Buffer.from(`\uFEFF${text}`, "utf16le")))).toBe(encoding);
      expect(refusal(new Uint8Array(Buffer.from(text, "utf16le")))).toBe(encoding);
      expect(refusal(utf8(text))).toBe(encoding);
      expect(refusal(new Uint8Array(Buffer.from(`<?xml version="1.0" encoding="iso-8859-1"?><svg ${NS}><text>é</text></svg>`, "latin1")))).toBe(encoding);
      expect(refusal(utf8(`<?xml version="1.0" encoding="iso-8859-1"?><svg ${NS}><text>é</text></svg>`))).toBe(encoding);

      const damaged = (line: number) => `svg: The SVG is damaged: it isn't valid XML (line ${line}). Export it again and try again.`;
      expect(refusal(utf8(`<svg ${NS}>\n<g>`))).toBe(damaged(2));
      expect(refusal(utf8(`<svg ${NS}>\n<g>\n</svg>`))).toBe(damaged(3));
      expect(refusal(utf8(`<svg ${NS}><text>&nbsp;</text></svg>`))).toBe(damaged(1));
      expect(refusal(utf8(`<svg ${NS}/>\n<svg ${NS}/>`))).toBe(damaged(2));
      expect(refusal(utf8(`<svg ${NS}/>text`))).toBe(damaged(1));
      expect(refusal(utf8(`<svg ${NS}><x:a/></svg>`))).toBe(damaged(1));

      const namespace = 'svg: The SVG has no `xmlns="http://www.w3.org/2000/svg"` on its svg tag, so it can\'t be shown. Export it again as a standalone SVG file.';
      expect(refusal(utf8("<svg/>"))).toBe(namespace);

      const entities = "svg: The SVG declares its own entities, which icons can't use. Export it again as plain SVG.";
      expect(refusal(utf8(`<!DOCTYPE svg [<!ENTITY a "b">]><svg ${NS}/>`))).toBe(entities);
      // As older Illustrator writes it: the namespace itself is an entity.
      expect(refusal(utf8('<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.0//EN" "x.dtd" [\n<!ENTITY ns_svg "http://www.w3.org/2000/svg">\n]>\n<svg xmlns="&ns_svg;"/>'))).toBe(entities);

      const script = "svg: The SVG contains a script, which icons can't use. Export it again without scripts.";
      for (const bad of ["<script>1</script>", '<foreignObject><h:SCRIPT xmlns:h="http://www.w3.org/1999/xhtml"/></foreignObject>', '<g onload="x()"/>', '<a href="java&#10;script:x()"/>', '<a xmlns:xlink="http://www.w3.org/1999/xlink" xlink:href=" JavaScript:x()"/>']) expect(refusal(utf8(`<svg ${NS}>${bad}</svg>`)), bad).toBe(script);
    });

    it("over 256 KB gets the size message, without being parsed", () => {
      expect(refusal(utf8(`<svg>${" ".repeat(ICON_MAX_BYTES)}`))).toBe("size: The icon is 257 KB; the most is 256 KB. Simplify the SVG, or use a 256×256 PNG.");
    });

    it("is checked quickly, even one made to be slow to parse", () => {
      // sax takes minutes over some of these when nothing stops it, which would hang the host.
      const fill = (open: string, close = "") => {
        const n = Math.floor((ICON_MAX_BYTES - 100) / (open.length + close.length));
        return utf8(`<svg ${NS}>${open.repeat(n)}${close.repeat(n)}</svg>`);
      };
      for (const [open, close] of [["<g>"], ["<g>", "</g>"], ['<g xmlns:b="x">', "</g>"], ["<!--"], ["<?"], ["<!a "]] as [string, string?][]) {
        const start = performance.now();
        expect(refusal(fill(open, close)), open).toMatch(/^svg: The SVG is damaged/);
        expect(performance.now() - start, open).toBeLessThan(5000);
      }
      expect(refusal(utf8(`<svg ${NS}>${"<g>".repeat(100)}${"</g>".repeat(100)}</svg>`))).toBe("accepted");
    });
  });

  it("stores, lists and deletes in the store, and migrates an older database", () => {
    const db = new DatabaseSync(":memory:");
    // An existing database one migration behind.
    db.exec("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    for (const m of MIGRATIONS.slice(0, -1)) typeof m === "string" ? db.exec(m) : m(db);
    db.prepare("INSERT INTO meta (key, value) VALUES ('schema', ?)").run(String(MIGRATIONS.length - 1));
    const s = new Store(db, Date.now);
    expect(db.prepare("SELECT value FROM meta WHERE key = 'schema'").get()).toEqual({ value: String(MIGRATIONS.length) });
    expect(s.getProjectIcon("a")).toBeUndefined();
    s.setProjectIcon("a", "image/png", PNG);
    s.setProjectIcon("a", "image/jpeg", JPG);
    s.setProjectIcon("b", "image/png", PNG);
    expect(s.getProjectIcon("a")).toEqual({ mime: "image/jpeg", bytes: JPG });
    expect(s.listProjectIcons().map((i) => i.project)).toEqual(["a", "b"]);
    expect(s.deleteProjectIcon("a")).toBe(true);
    expect(s.deleteProjectIcon("a")).toBe(false);
  });
});
