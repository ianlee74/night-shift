import { safeStorage } from "electron";
import fs from "node:fs";

/**
 * Secrets, encrypted with Electron's safeStorage (DPAPI on Windows) in `<home>/secrets.json`.
 * Only main can decrypt them; the engine host asks by name. Values are never logged, never sent
 * to the renderer and never returned by a command.
 */
export class SecretFile {
  constructor(
    private readonly file: string,
    private readonly log: (m: string) => void = () => {},
  ) {}

  private get backup() {
    return `${this.file}.bak`;
  }

  /**
   * Everything saved. Only a file that isn't there means "none yet": one that can't be opened right now
   * is an error, because the next save would otherwise replace every secret with just the new one.
   */
  private read(): Record<string, string> {
    let text: string;
    try {
      text = fs.readFileSync(this.file, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return {};
      throw new Error(`The saved secrets can't be read right now (${(e as Error).message}). Nothing was changed; try again`, { cause: e });
    }
    const all = parse(text);
    if (all) return all;
    // Damaged (a power cut, a full disk): keep it for the owner, and go back to the copy of the last good save.
    const aside = `${this.file}.damaged-${Date.now()}`;
    fs.renameSync(this.file, aside);
    const saved = fs.existsSync(this.backup) ? parse(fs.readFileSync(this.backup, "utf8")) : null;
    this.log(`${this.file} was damaged and is kept as ${aside}. ${saved ? "The backup copy is used instead." : "There is no backup copy, so secrets have to be entered again."}`);
    if (saved) this.write(saved);
    return saved ?? {};
  }

  private write(all: Record<string, string>) {
    const text = JSON.stringify(all, null, 2);
    // The backup is the same save, not the one before, so a deleted secret is gone from both.
    for (const to of [this.file, this.backup]) {
      const tmp = `${to}.tmp`;
      const fd = fs.openSync(tmp, "w", 0o600);
      try {
        fs.writeFileSync(fd, text);
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      fs.renameSync(tmp, to);
    }
  }

  async get(name: string): Promise<string | undefined> {
    const v = this.read()[name];
    if (v === undefined) return undefined;
    const r = await safeStorage.decryptStringAsync(Buffer.from(v, "base64"));
    // The OS key was rotated: save it again under the new key.
    if (r.shouldReEncrypt && this.read()[name] === v) await this.set(name, r.result).catch(() => {});
    return r.result;
  }

  async set(name: string, value: string) {
    if (!(await safeStorage.isAsyncEncryptionAvailable())) throw new Error("Secure storage isn't available on this machine, so the secret wasn't saved.");
    const enc = await safeStorage.encryptStringAsync(value);
    // Read after the await so two saves in a row don't lose one.
    const all = this.read();
    all[name] = enc.toString("base64");
    this.write(all);
  }

  delete(name: string) {
    const all = this.read();
    if (name in all) {
      delete all[name];
      this.write(all);
    }
  }

  list(): string[] {
    return Object.keys(this.read()).sort();
  }
}

function parse(text: string): Record<string, string> | null {
  try {
    const v = JSON.parse(text) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, string>) : null;
  } catch {
    return null;
  }
}
