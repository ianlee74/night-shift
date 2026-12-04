import { safeStorage } from "electron";
import fs from "node:fs";

/**
 * Secrets, encrypted with Electron's safeStorage (DPAPI on Windows) in `<home>/secrets.json`.
 * Only main can decrypt them; the engine host asks by name. Values are never logged, never sent
 * to the renderer and never returned by a command.
 */
export class SecretFile {
  constructor(private readonly file: string) {}

  private read(): Record<string, string> {
    try {
      return JSON.parse(fs.readFileSync(this.file, "utf8")) as Record<string, string>;
    } catch {
      return {};
    }
  }

  private write(all: Record<string, string>) {
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(all, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  async get(name: string): Promise<string | undefined> {
    const v = this.read()[name];
    if (v === undefined) return undefined;
    const r = await safeStorage.decryptStringAsync(Buffer.from(v, "base64"));
    // The OS key was rotated: save it again under the new key.
    if (r.shouldReEncrypt) await this.set(name, r.result).catch(() => {});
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
