import { DurableObject } from "cloudflare:workers";
import { canonical, hashOf, KINDS, type Kind, type Resource } from "./resources.ts";

export type Written = { ok: true; resource: Resource } | { ok: false; status: 400 | 404 | 409; message: string };

// The live agents and environments, every version of them. A session names the version it wants, so a change never reaches
// a session that is already running, and an old version can always be read again.
export class Registry extends DurableObject {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS versions (kind TEXT, id TEXT, version INTEGER, name TEXT, hash TEXT, config TEXT, at TEXT, PRIMARY KEY (kind, id, version))");
  }

  // The newest version of everything.
  list(): Resource[] {
    return this.ctx.storage.sql
      .exec<{ kind: Kind; id: string; name: string; version: number; hash: string; at: string }>(
        "SELECT kind, id, name, version, hash, at FROM versions AS one WHERE version = (SELECT MAX(version) FROM versions WHERE kind = one.kind AND id = one.id) ORDER BY kind, name",
      )
      .toArray();
  }

  read(kind: Kind, id: string, version: number): { name: string; config: string } | null {
    return this.ctx.storage.sql.exec<{ name: string; config: string }>("SELECT name, config FROM versions WHERE kind = ? AND id = ? AND version = ?", kind, id, version).toArray()[0] ?? null;
  }

  // Makes a resource (no id), or the next version of one. `expected` is the version the caller thinks is live.
  async write(kind: Kind, config: unknown, id?: string, expected?: number): Promise<Written> {
    const checked = KINDS[kind].safeParse(config);
    if (!checked.success) return { ok: false, status: 400, message: checked.error.issues.map((issue) => `${issue.path.join(".") || kind}: ${issue.message}`).join("; ") };
    const hash = await hashOf(checked.data);
    // No await from here on, so nothing can come in between the look and the write.
    const all = this.list().filter((one) => one.kind === kind);
    const live = all.find((one) => one.id === id);
    if (id !== undefined && !live) return { ok: false, status: 404, message: `There is no ${kind} ${id}.` };
    if (live && live.version !== expected) return { ok: false, status: 409, message: `${live.name} is at version ${live.version}, not ${expected}. Somebody changed it.` };
    if (all.some((one) => one.name === checked.data.name && one.id !== id)) return { ok: false, status: 409, message: `There is already ${kind === "agent" ? "an agent" : "an environment"} called ${checked.data.name}.` };
    const resource: Resource = {
      kind,
      id: live?.id ?? `${kind === "agent" ? "agent" : "env"}_${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`,
      name: checked.data.name,
      version: (live?.version ?? 0) + 1,
      hash,
      at: new Date().toISOString(),
    };
    this.ctx.storage.sql.exec("INSERT INTO versions VALUES (?, ?, ?, ?, ?, ?, ?)", kind, resource.id, resource.version, resource.name, hash, canonical(checked.data), resource.at);
    return { ok: true, resource };
  }
}
