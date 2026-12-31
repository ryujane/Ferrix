import { cleanup, effect, signal, untracked } from "nsh";
import { translateDynamic } from "../../i18n";
import { aiClient } from "./client";
import { parseAiCommand } from "./command";
import type {
  AiAttachment,
  AiProvider,
  AiProviderInput,
  AiSession,
  AiSnapshot,
} from "./contract";
import {
  checkAttachments,
  context,
  conversation,
  exportText,
  hasHistory,
  id,
  prefix,
  search,
  totals,
} from "./conversation";
import { createDispatch } from "./dispatch";
import { createHistory } from "./history";
import type { AiState, AiStateOptions } from "./state-api";
import { createTargets } from "./targets";

export type * from "./state-api";

export function createAiState(
  options: AiStateOptions,
  client = aiClient,
): AiState {
  const { hub, credentials } = options;
  const selected = signal("");
  const error = signal("");
  const clearError = () => error.set("");
  const fail = (key: string, cause?: unknown) => {
    const code = (cause as { code?: string })?.code;
    const message =
      translateDynamic("ai.state." + key) +
      (code && /^[A-Z_0-9]{2,64}$/.test(code) ? " (" + code + ")" : "");
    error.set(message);
    return message;
  };
  const history = createHistory(client, (cause) => fail("failed", cause));
  const { get, update, preferences, providers, loading } = history;
  const current = () => get(selected());
  const provider = (s = current()) =>
    providers().find((p) => p.enabled && p.id === s?.providerId);
  const model = (s = current()) =>
    provider(s)?.models.find((m) => m.enabled && m.id === s?.model);
  const vaultLocked = () =>
    !credentials.available() ||
    (credentials.status().provider === "keepass" &&
      !credentials.status().keepassUnlocked);
  function needsCredentials(p?: AiProvider) {
    return (
      !!p &&
      (p.auth !== "none" ||
        p.hasApiKey ||
        p.headers.length > 0 ||
        p.proxy.hasPassword)
    );
  }
  const locked = (p = provider()) => vaultLocked() && needsCredentials(p);

  // The native store is authoritative. Use only public metadata and submitted
  // edits here, never request a secret to decide if a probe is available.
  function checkProbe({ provider: draft, secret }: AiProviderInput) {
    if (!vaultLocked()) return;
    const saved = providers().find((p) => p.id === draft.id);
    if (
      needsCredentials(draft) ||
      needsCredentials(saved) ||
      secret?.apiKey ||
      secret?.proxyPassword ||
      Object.values(secret?.headers ?? {}).some(Boolean)
    )
      throw new Error(fail("locked"));
  }

  const targets = createTargets(hub, client, () => fail("target"));
  const changing = new Set<string>();
  let closing: Promise<void> | undefined;
  const dispatch = createDispatch({
    client,
    get,
    update,
    preferences,
    provider,
    model,
    targets,
    fail,
    refreshStats: history.refreshStats,
    blocked(s) {
      if (vaultLocked() && needsCredentials(provider(s))) {
        fail("locked");
        return true;
      }
      if (loading() || closing || changing.has(s.providerId)) {
        fail("busy");
        return true;
      }
      return false;
    },
  });

  function select(sid: string) {
    if (sid === selected() || !get(sid)) return;
    const previous = current();
    selected.set(sid);
    if (previous && !hasHistory(previous) && !dispatch.busy(previous.id)) {
      void release(previous);
      history.remove(previous.id);
    }
  }

  function create(temporary = false) {
    const target = targets.describe();
    const s = conversation(
      history.initialModel(),
      target ? [target] : [],
      temporary,
    );
    history.add(s);
    select(s.id);
    if (target) targets.bind(s.id, target);
    return s;
  }
  const ensure = () => current() ?? create();
  const target = (targetId: string) =>
    current()?.targets.find((t) => t.id === targetId);
  function editable(s: AiSession) {
    if (!dispatch.busy(s.id)) return true;
    fail("busy");
    return false;
  }

  function bind(connectionId: string, database: number) {
    const s = ensure();
    if (!editable(s)) return;
    const next = targets.describe(connectionId, database);
    if (!next) return void fail("target");
    const same = s.targets.find(
      (t) => t.connectionId === connectionId && t.database === database,
    );
    if (same && targets.bound(s.id, same.id)) return;
    if (same) void targets.forget(s.id, same.id);
    targets.bind(s.id, next);
    update(s.id, { targets: [...s.targets.filter((t) => t !== same), next] });
  }

  function unbind(targetId: string) {
    const s = current();
    if (!s || !target(targetId) || !editable(s)) return;
    void targets.forget(s.id, targetId);
    update(s.id, { targets: s.targets.filter((t) => t.id !== targetId) });
  }

  function release(s: AiSession) {
    return Promise.all([dispatch.stop(s.id, true), targets.forget(s.id)]);
  }

  function remove(sid: string) {
    const s = get(sid);
    if (!s) return;
    void release(s);
    history.remove(sid);
    if (selected() === sid) create();
  }

  function clear() {
    const s = current();
    if (!s) return;
    void release(s);
    history.remove(s.id);
    const fresh = {
      ...conversation(s, [], s.temporary),
      instructions: s.instructions,
      parameters: s.parameters,
    };
    history.add(fresh);
    selected.set(fresh.id);
  }

  async function clearHistory() {
    for (const s of history.sessions()) void release(s);
    const result = history.clear();
    selected.set("");
    create();
    return result;
  }

  function prune() {
    const days = preferences().historyDays;
    if (!days) return;
    const cutoff = Date.now() - days * 86400000;
    for (const s of history.sessions())
      if (!s.temporary && !dispatch.busy(s.id) && s.updatedAt < cutoff)
        remove(s.id);
  }

  function setModel(providerId: string, name: string) {
    const s = ensure();
    if (!editable(s)) return;
    if (!model({ ...s, providerId, model: name })) return void fail("model");
    if (s.providerId !== providerId) void targets.revoke(s.id);
    update(s.id, { providerId, model: name });
  }

  async function changeProvider(
    providerId: string,
    action: () => Promise<AiSnapshot>,
  ) {
    if (changing.has(providerId)) {
      fail("busy");
      return false;
    }
    changing.add(providerId);
    try {
      const affected = history
        .sessions()
        .filter((s) => s.providerId === providerId);
      await Promise.all(
        affected.map((s) =>
          Promise.all([dispatch.stop(s.id, true), targets.revoke(s.id)]),
        ),
      );
      return await history.settings(action);
    } finally {
      changing.delete(providerId);
    }
  }

  function attach(file: AiAttachment) {
    const s = ensure();
    const next = [...s.draftAttachments, file];
    const issue = checkAttachments(next, model(s));
    if (issue) {
      fail(issue);
      return false;
    }
    if (s.draftAttachments.some((f) => f.id === file.id)) return false;
    update(s.id, { draftAttachments: next });
    return true;
  }

  function send(text?: string) {
    const s = ensure();
    const message = text ?? s.draft;
    if (!message.trim() && !s.draftAttachments.length) return;
    clearError();
    if (dispatch.submit(s, { text: message, attachments: s.draftAttachments }))
      update(s.id, { draft: "", draftAttachments: [] });
  }

  function command(targetId: string, text: string) {
    const s = current();
    if (!s || s.mode !== "agent") return void fail("tools");
    if (!target(targetId) || !targets.bound(s.id, targetId))
      return void fail("target");
    const argv = parseAiCommand(text);
    if (!argv) return void fail("failed");
    dispatch.submit(s, { text, attachments: [], targetId, command: argv });
  }

  // Branches inherit the captured connection choices, never their permissions.
  function fork(
    s: AiSession,
    length: number,
    draft = "",
    files: AiAttachment[] = [],
  ) {
    const now = Date.now();
    const next = {
      ...prefix(s, length),
      id: id(),
      createdAt: now,
      updatedAt: now,
      pinned: false,
      draft,
      draftAttachments: files,
    };
    history.add(next, true);
    selected.set(next.id);
    for (const item of next.targets)
      if (targets.bound(s.id, item.id)) targets.bind(next.id, item);
  }

  function replay(messageId: string, text?: string) {
    const s = current();
    if (!s || !editable(s)) return;
    let index = s.messages.findIndex((m) => m.id === messageId);
    if (index < 0) return;
    if (s.messages[index].role === "assistant") index--;
    const user = s.messages[index];
    if (user?.role !== "user") return;
    fork(s, index, text ?? user.content, user.attachments);
    send();
  }

  function shutdown() {
    if (!closing)
      closing = Promise.all(history.sessions().map(release))
        .then(history.flush)
        .finally(() => {
          closing = undefined;
        });
    return closing;
  }

  let backend = credentials.status().provider;
  let wasLocked = vaultLocked();
  effect(() => {
    const next = credentials.status().provider;
    const nowLocked = vaultLocked();
    const invalidate = (!wasLocked && nowLocked) || backend !== next;
    wasLocked = nowLocked;
    backend = next;
    if (invalidate)
      untracked(() => {
        for (const s of history.sessions()) void release(s);
      });
  });
  effect(() => {
    hub.live();
    untracked(() => {
      for (const { sessionId, target } of targets.disconnected()) {
        if (get(sessionId)?.mode === "agent") void dispatch.stop(sessionId);
        void targets.forget(sessionId, target.id);
      }
    });
  });
  void history.load().then(prune);
  cleanup(() => {
    void shutdown();
  });

  return {
    loading,
    vaultLocked,
    locked,
    error,
    clearError,
    shutdown,
    providers,
    preferences,
    stats: history.stats,
    usageTrend: history.usageTrend,
    cachedModels: client.cachedModels,
    saveProvider: (input, catalog) =>
      changeProvider(input.provider.id, () =>
        client.saveProvider(input, catalog),
      ),
    deleteProvider: (pid) =>
      changeProvider(pid, () => client.deleteProvider(pid)),
    async savePreferences(value) {
      const success = await history.settings(() =>
        client.savePreferences(value),
      );
      if (success) prune();
      return success;
    },
    async testProvider(input, name) {
      checkProbe(input);
      return client.testProvider(input, name);
    },
    async listModels(input) {
      checkProbe(input);
      return client.listModels(input);
    },
    exportData: client.exportData,
    importData: (json) => history.settings(() => client.importData(json)),
    resetStats: history.resetStats,
    clearHistory,
    sessions: (query) => search(history.sessions(), dispatch.busy, query),
    current,
    ensure,
    create,
    select,
    pin: (sid, pinned) => update(sid, { pinned }),
    rename(sid, title) {
      if (title.trim()) update(sid, { title: title.trim() });
    },
    remove,
    clear,
    exportSession(format, sid = selected()) {
      const s = get(sid);
      return s ? exportText(s, format) : "";
    },
    branch(messageId) {
      const s = current();
      const index = s?.messages.findIndex((m) => m.id === messageId) ?? -1;
      if (s && index >= 0 && editable(s)) fork(s, index + 1);
    },
    edit: replay,
    regenerate: (messageId) => replay(messageId),
    model: () => model(),
    setModel,
    setMode(mode) {
      const s = ensure();
      if (!editable(s)) return;
      if (s.mode !== mode) void targets.revoke(s.id);
      update(s.id, { mode });
    },
    setInstructions: (instructions) => update(ensure().id, { instructions }),
    setParameters: (parameters) => update(ensure().id, { parameters }),
    context: () => context(current(), model(), preferences().instructions),
    totals: (sid = selected()) => totals(get(sid)?.messages ?? []),
    compact() {
      const s = current();
      if (s && s.messages.length > s.summaryThrough)
        dispatch.submit(s, { text: "", attachments: [], summary: true });
    },
    connections: targets.connections,
    bind,
    unbind,
    target,
    bound: (tid) => targets.bound(selected(), tid),
    authorized: (tid) => !!targets.lookup(selected(), tid)?.authorized,
    revoke(tid) {
      if (!target(tid)) return;
      void dispatch.stop(selected());
      void targets.revoke(selected(), tid);
    },
    setDraft: (text) => history.draft(ensure().id, text),
    quick(prompt, attachments = []) {
      options.openPanel();
      const s = ensure();
      if (prompt)
        history.draft(s.id, [s.draft, prompt].filter(Boolean).join("\n"));
      for (const file of attachments) attach(file);
    },
    attachments: () => current()?.draftAttachments ?? [],
    attach,
    detach(fileId) {
      const s = current();
      if (s)
        update(s.id, {
          draftAttachments: s.draftAttachments.filter((f) => f.id !== fileId),
        });
    },
    command,
    send,
    running: dispatch.running,
    pending: dispatch.pending,
    run: (sid = selected()) => dispatch.run(sid),
    stop: (sid = selected()) => {
      void dispatch.stop(sid);
    },
    queue: (sid = selected()) => dispatch.queue(sid),
    editQueued: (jobId, text) => dispatch.editQueued(selected(), jobId, text),
    removeQueued: (jobId) => dispatch.removeQueued(selected(), jobId),
    sendNow: (jobId) => dispatch.sendNow(selected(), jobId),
    authorize: (rid, scope) => void dispatch.decide(selected(), rid, scope),
    enableAgent: (rid) => void dispatch.decide(selected(), rid, "agent"),
    approve: (rid, allow) => void dispatch.decide(selected(), rid, allow),
    resume: (rid) => void dispatch.decide(selected(), rid, "resume"),
  };
}
