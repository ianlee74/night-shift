import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { ICON_MAX_BYTES, IconError, iconExt, iconFromInput, iconOf, sniffImage, toDataUrl } from "../src/core/project-icon.js";
import { MIGRATIONS, Store } from "../src/core/store.js";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
const JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0]);
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50]);

describe("project icons", () => {
  it("sniffs PNG, JPEG and WebP, and refuses SVG and GIF", () => {
    expect(sniffImage(PNG)).toBe("image/png");
    expect(sniffImage(JPG)).toBe("image/jpeg");
    expect(sniffImage(WEBP)).toBe("image/webp");
    expect(sniffImage(new Uint8Array(Buffer.from("<svg xmlns='x'/>")))).toBeNull();
    expect(sniffImage(new Uint8Array(Buffer.from("GIF89a...")))).toBeNull();
    expect(() => iconOf(new Uint8Array(Buffer.from("GIF89a...")))).toThrow("An icon must be a PNG, JPEG or WebP image.");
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
    expect([iconExt("image/png"), iconExt("image/jpeg"), iconExt("image/webp")]).toEqual(["png", "jpg", "webp"]);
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
