import type { Secrets } from "../core/gateway.js";
import type { HostMessage, HostRequest, SecretOp } from "../shared/protocol.js";

/** The host's view of main's secret store: each call is a message to main and its reply. */
export class HostSecrets implements Secrets {
  private next = 1;
  private pending = new Map<number, (r: Extract<HostRequest, { type: "secretReply" }>) => void>();

  constructor(private readonly post: (m: HostMessage) => void) {}

  /** Feed main's replies here. */
  reply(r: Extract<HostRequest, { type: "secretReply" }>) {
    const done = this.pending.get(r.id);
    this.pending.delete(r.id);
    done?.(r);
  }

  private ask(op: SecretOp, name?: string, value?: string) {
    const id = this.next++;
    return new Promise<Extract<HostRequest, { type: "secretReply" }>>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("The secret store didn't answer."));
      }, 10_000);
      this.pending.set(id, (r) => {
        clearTimeout(timer);
        if (r.ok) resolve(r);
        else reject(new Error(r.error ?? "Secret store error"));
      });
      this.post({ type: "secret", id, op, name, value });
    });
  }

  async get(name: string) {
    return (await this.ask("get", name)).value;
  }
  async set(name: string, value: string) {
    await this.ask("set", name, value);
  }
  async delete(name: string) {
    await this.ask("delete", name);
  }
  async list() {
    return (await this.ask("list")).names ?? [];
  }
}
