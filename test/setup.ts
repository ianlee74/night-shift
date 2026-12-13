import { vi } from "vitest";
import { setPriceFetch } from "../src/providers/price-pages.js";

// Tests never read the vendors' price pages from the web: a provider falls back to its own copy,
// and the price-page tests give their pages explicitly.
setPriceFetch(async (url) => {
  throw new Error(`no network in tests (${url})`);
});

// Every test database skips SQLite's flush to disk after each write. A test never outlives a power
// cut, and those flushes are most of the time the engine tests take on a CI runner. The app's own
// database (src/host/storage.ts) is not affected: this runs only under vitest.
vi.mock("node:sqlite", async (importOriginal) => {
  const sqlite = await importOriginal<typeof import("node:sqlite")>();
  class DatabaseSync extends sqlite.DatabaseSync {
    constructor(...args: ConstructorParameters<typeof sqlite.DatabaseSync>) {
      super(...args);
      if (this.isOpen) this.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = OFF;");
    }
  }
  return { ...sqlite, DatabaseSync };
});
