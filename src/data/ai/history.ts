import { signal } from "nsh";
import type { aiClient } from "./client";
import { hasHistory } from "./conversation";
import { defaultModel } from "./model-selection";
import {
  defaultAiPreferences,
  type AiSession,
  type AiSnapshot,
} from "./contract";

// Own the in-memory sessions here. A native write returns a whole snapshot,
// which may already be behind the composer and other streaming sessions.
export function createHistory(
  client: typeof aiClient,
  fail: (cause: unknown) => void,
) {
  const providers = signal<AiSnapshot["providers"]>([]);
  const stats = signal<AiSnapshot["stats"]>([]);
  const usageTrend = signal<AiSnapshot["usageTrend"]>([]);
  const preferences = signal(defaultAiPreferences);
  const sessions = signal<AiSession[]>([]);
  const loading = signal(true);
  const get = (sid: string) => sessions().find((s) => s.id === sid);
  const initialModel = () =>
    defaultModel(providers(), preferences(), sessions());
  const drafts = new Map<string, ReturnType<typeof setTimeout>>();
  const pending = new Map<string, AiSession>();
  // Clearing the last draft must also remove its previously saved contents.
  const persisted = new Set<string>();
  let cleared = false;
  let chain: Promise<unknown> = Promise.resolve();

  function write(
    action: () => Promise<AiSnapshot | undefined>,
    settings = false,
  ) {
    const operation = chain.then(async () => {
      try {
        const snapshot = await action();
        if (snapshot) {
          stats.set(snapshot.stats);
          usageTrend.set(snapshot.usageTrend);
          if (settings) {
            providers.set(snapshot.providers);
            preferences.set(snapshot.preferences);
            // Opening chat can precede loading the store or enabling the first model.
            // Never reroute existing history or a manually selected provider.
            const unassigned = (s: AiSession) =>
              !s.providerId && !s.messages.length;
            if (sessions().some(unassigned)) {
              const choice = initialModel();
              if (choice)
                sessions.set(
                  sessions().map((s) =>
                    unassigned(s) ? { ...s, ...choice } : s,
                  ),
                );
            }
          }
        }
        return true;
      } catch (cause) {
        fail(cause);
        return false;
      }
    });
    chain = operation;
    return operation;
  }

  function cancelDraft(sid: string) {
    clearTimeout(drafts.get(sid));
    drafts.delete(sid);
  }

  async function erase(sid: string) {
    if (!persisted.has(sid)) return;
    const snapshot = await client.deleteSession(sid);
    persisted.delete(sid);
    return snapshot;
  }

  function save(sid: string) {
    cancelDraft(sid);
    const session = get(sid);
    if (!session || session.temporary) return;
    // A single UI action can append a turn and clear its draft together.
    // Only serialize the latest version, especially for large attachments.
    const scheduled = pending.has(sid);
    pending.set(sid, session);
    if (!scheduled)
      void write(async () => {
        const latest = pending.get(sid);
        pending.delete(sid);
        if (!latest || !get(sid)) return;
        if (!hasHistory(latest)) return erase(sid);
        const snapshot = await client.saveSession(latest);
        persisted.add(sid);
        return snapshot;
      });
  }

  function update(sid: string, patch: Partial<AiSession>, persist = true) {
    if (!get(sid)) return;
    sessions.set(
      sessions().map((s) =>
        s.id === sid ? { ...s, ...patch, updatedAt: Date.now() } : s,
      ),
    );
    if (persist) save(sid);
  }

  function draft(sid: string, text: string) {
    update(sid, { draft: text }, false);
    cancelDraft(sid);
    if (!get(sid)?.temporary)
      drafts.set(
        sid,
        setTimeout(() => save(sid), 350),
      );
  }

  function remove(sid: string) {
    cancelDraft(sid);
    pending.delete(sid);
    const session = get(sid);
    sessions.set(sessions().filter((s) => s.id !== sid));
    if (session && !session.temporary) void write(() => erase(sid));
  }

  function clear() {
    cleared = true;
    pending.clear();
    for (const sid of drafts.keys()) cancelDraft(sid);
    sessions.set([]);
    return write(async () => {
      const snapshot = await client.clearHistory();
      persisted.clear();
      return snapshot;
    });
  }

  function load() {
    return write(async () => {
      const snapshot = await client.load();
      if (cleared) return snapshot;
      const restored = snapshot.sessions
        .filter((s) => !s.temporary && !get(s.id) && hasHistory(s))
        .map((s) => ({
          ...s,
          messages: s.messages.map((m) =>
            m.status === "streaming"
              ? { ...m, status: "cancelled" as const }
              : m,
          ),
        }));
      for (const s of restored) persisted.add(s.id);
      sessions.set([...sessions(), ...restored]);
      return snapshot;
    }, true).finally(() => loading.set(false));
  }

  return {
    sessions,
    get,
    loading,
    providers,
    preferences,
    initialModel,
    stats,
    usageTrend,
    load,
    update,
    draft,
    add(s: AiSession, persist = false) {
      sessions.set([s, ...sessions()]);
      if (persist) save(s.id);
    },
    settings: (action: () => Promise<AiSnapshot>) => write(action, true),
    refreshStats: () => {
      void write(() => client.load());
    },
    resetStats: () => write(() => client.resetStats()),
    remove,
    clear,
    async flush() {
      for (const sid of drafts.keys()) save(sid);
      await chain;
    },
  };
}
