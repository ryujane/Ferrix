import { signal } from "nsh";
import type { aiClient } from "./client";
import type { AiSession, AiTarget } from "./contract";
import { id } from "./conversation";
import type { AiStateOptions } from "./state-api";

type Binding = {
  sessionId: string;
  handle: Parameters<typeof aiClient.bind>[2];
  target: AiTarget;
  ready: boolean;
  authorized: boolean;
  once: boolean;
  pending?: Promise<void>;
};

// Native handles are scoped to (session, target). A new RedisSession can have
// the same connection ID and generation, so never restore bindings by metadata.
export function createTargets(
  hub: AiStateOptions["hub"],
  client: typeof aiClient,
  failed: () => void,
) {
  const bindings = signal<Binding[]>([]);
  const live = (connectionId: string) =>
    hub.live().find((c) => c.id === connectionId);

  function describe(
    connectionId = hub.activeId(),
    database?: number,
  ): AiTarget | undefined {
    if (!connectionId) return;
    const connection = live(connectionId);
    if (!connection) return;
    const info = connection.session.getInfo();
    const db = database ?? info.database;
    if (
      info.closed ||
      !Number.isInteger(db) ||
      db < 0 ||
      db > 2147483647 ||
      (info.mode.toLowerCase() === "cluster" && db !== 0)
    )
      return;
    return {
      id: id(),
      connectionId,
      name: connection.name,
      database: db,
      generation: info.generation,
    };
  }

  function lookup(sessionId: string, targetId: string) {
    return bindings().find(
      (b) =>
        b.sessionId === sessionId &&
        b.target.id === targetId &&
        live(b.target.connectionId)?.session === b.handle,
    );
  }

  function bind(sessionId: string, target: AiTarget) {
    const connection = live(target.connectionId);
    if (!connection) return;
    const entry: Binding = {
      sessionId,
      target,
      handle: connection.session,
      ready: false,
      authorized: false,
      once: false,
    };
    bindings.set([...bindings(), entry]);
    entry.pending = client
      .bind(sessionId, target, connection.session)
      .then(async () => {
        if (!bindings().includes(entry)) {
          await client.unbind(sessionId, target.id);
          return;
        }
        entry.ready = true;
        bindings.set([...bindings()]);
      })
      .catch(() => {
        if (!bindings().includes(entry)) return;
        bindings.set(bindings().filter((b) => b !== entry));
        failed();
      });
  }

  function forget(sessionId: string, targetId?: string) {
    bindings.set(
      bindings().filter(
        (b) =>
          b.sessionId !== sessionId ||
          (targetId !== undefined && b.target.id !== targetId),
      ),
    );
    const task = targetId
      ? client.unbind(sessionId, targetId)
      : client.release(sessionId);
    return task.catch(failed);
  }

  function grant(sessionId: string, targetId: string, once: boolean) {
    const entry = lookup(sessionId, targetId);
    if (!entry?.ready) return;
    entry.authorized = true;
    entry.once = once;
    bindings.set([...bindings()]);
  }

  function revoke(sessionId: string, targetId?: string, onceOnly = false) {
    const pending = [];
    for (const entry of bindings()) {
      if (
        entry.sessionId !== sessionId ||
        (targetId && entry.target.id !== targetId)
      )
        continue;
      if (onceOnly && !entry.once) continue;
      entry.authorized = false;
      entry.once = false;
      if (!onceOnly)
        pending.push(client.revoke(sessionId, entry.target.id).catch(failed));
    }
    bindings.set([...bindings()]);
    return Promise.all(pending);
  }

  return {
    describe,
    bind,
    lookup,
    forget,
    grant,
    revoke,
    bound: (sessionId: string, targetId: string) =>
      !!lookup(sessionId, targetId)?.ready,
    pending: (s: AiSession) =>
      Promise.all(s.targets.map((t) => lookup(s.id, t.id)?.pending)),
    connections: () =>
      hub.live().flatMap((c) => {
        const info = c.session.getInfo();
        return info.closed
          ? []
          : [{ id: c.id, name: c.name, database: info.database }];
      }),
    disconnected: () =>
      bindings().filter(
        (b) => live(b.target.connectionId)?.session !== b.handle,
      ),
  };
}
