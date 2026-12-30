import { signal } from "nsh";
import { expect, test } from "nsh/test";
import type { LiveConnection } from "../connections/connection-state";
import type { CredentialStatus } from "../credential-settings";
import type { aiClient } from "./client";
import {
  defaultAiPreferences,
  type AiEvent,
  type AiProvider,
  type AiRequest,
  type AiSession,
  type AiSnapshot,
} from "./contract";
import { conversation } from "./conversation";
import { createAiState } from "./state";

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 5));
async function until(ready: () => boolean) {
  for (let i = 0; i < 200 && !ready(); ++i) await tick();
  expect(ready()).toBe(true);
}

function connection(id: string, database: number) {
  return {
    id,
    name: id,
    session: {
      getInfo: () => ({
        mode: "standalone",
        generation: "1",
        closed: false,
        database,
      }),
    },
  } as LiveConnection;
}

function provider(id: string): AiProvider {
  return {
    id,
    name: id.toUpperCase(),
    enabled: true,
    baseUrl: "",
    fullUrl: false,
    protocol: "openai",
    auth: "none",
    headers: [],
    hasApiKey: false,
    timeoutMs: 12000,
    stream: true,
    proxy: {
      kind: "direct",
      host: "",
      port: 0,
      username: "",
      hasPassword: false,
    },
    models: [
      {
        id: "a",
        name: "model A",
        enabled: true,
        tools: "yes",
        vision: id === "one" ? "auto" : "no",
        reasoning: "auto",
        maxTokens: 100,
        contextWindow: 500,
      },
    ],
  };
}

// All requests stay inside this fixture, including title and summary generation.
async function fixture(sessions: AiSession[] = [], delayLoad?: Promise<void>) {
  const requests: AiRequest[] = [],
    writes: AiSession[] = [],
    cancelled: string[] = [];
  const decisions: unknown[][] = [];
  const events: AiEvent[][] = [];
  const probes: string[] = [],
    deleted: string[] = [];
  const snapshot: AiSnapshot = {
    providers: [provider("one"), provider("two")],
    sessions,
    stats: [{ providerId: "one", model: "a", requests: 1, period: "total" }],
    preferences: {
      ...defaultAiPreferences,
      providerId: "one",
      model: "a",
      autoTitle: false,
      historyDays: 7,
    },
  };
  const unexpected = async (): Promise<never> => {
    throw new Error("unexpected native call");
  };
  const client = {
    saveProvider: unexpected,
    resetStats: unexpected,
    importData: unexpected,
    exportData: unexpected,
    saveFile: unexpected,
    readAttachment: unexpected,
    listModels: async ({ provider }) => {
      probes.push("list:" + provider.id);
      return ["a"];
    },
    testProvider: async ({ provider }) => {
      probes.push("test:" + provider.id);
      return { latencyMs: 1, message: "ok" };
    },
    redact: () => {
      throw new Error("unexpected preview");
    },
    load: async () => {
      await delayLoad;
      return snapshot;
    },
    savePreferences: async (preferences) => ({ ...snapshot, preferences }),
    saveSession: async (s) => {
      writes.push(s);
      return snapshot;
    },
    clearHistory: async () => {
      deleted.push("all");
      return { ...snapshot, sessions: [] };
    },
    deleteSession: async (id) => {
      deleted.push(id);
      return snapshot;
    },
    deleteProvider: async (id) => ({
      ...snapshot,
      providers: snapshot.providers.filter((p) => p.id !== id),
    }),
    start: async (request) => String(requests.push(request) - 1),
    poll: async (runId) => events[Number(runId)]?.splice(0) ?? [],
    cancel: async (runId) => {
      cancelled.push(runId);
      events[Number(runId)] = [{ type: "cancelled" }];
    },
    bind: async () => {},
    unbind: async () => {},
    release: async () => {},
    revoke: async () => {},
    authorize: async (...args) => {
      decisions.push(args);
    },
    approve: async (...args) => {
      decisions.push(args);
    },
    resume: async (...args) => {
      decisions.push(args);
    },
  } satisfies typeof aiClient;
  const activeId = signal<string | undefined>("alpha");
  const live = signal([connection("alpha", 4), connection("beta", 0)]);
  const status = signal<CredentialStatus>({
    provider: "keepass",
    keepassExists: true,
    keepassUnlocked: true,
    filePath: "",
  });
  const ai = createAiState(
    {
      hub: { live, activeId },
      credentials: { status, available: signal(true) },
      language: () => "en",
      openPanel() {},
    },
    client,
  );
  if (!delayLoad) await until(() => !ai.loading());
  return {
    ai,
    requests,
    writes,
    cancelled,
    events,
    decisions,
    probes,
    deleted,
    live,
    activeId,
    status,
    client,
  };
}

const done: AiEvent = { type: "done" };

test("AI quick actions and temporary Ask never persist or inherit workspace changes", async () => {
  const { ai, requests, writes, activeId, events } = await fixture();
  const s = ai.create(true);
  ai.setDraft("draft");
  activeId.set("beta");
  ai.quick("more");
  expect(ai.current()?.draft).toBe("draft\nmore");
  expect(ai.current()?.targets[0].connectionId).toBe("alpha");
  expect(requests.length).toBe(0);
  events.push([{ type: "delta", text: "ok" }, done]);
  ai.send();
  await until(() => !ai.running());
  expect(requests[0].mode).toBe("ask");
  expect(requests[0].targets).toEqual([]);
  expect(requests[0].temporary).toBe(true);
  expect(ai.totals().cost).toBe(undefined);
  ai.branch(ai.current()!.messages[1].id);
  expect(ai.current()?.temporary).toBe(true);
  ai.remove(s.id);
  await ai.shutdown();
  expect(writes).toEqual([]);
});

test("AI runs three sessions, edits waiting work and interrupts a stream only by explicit choice", async () => {
  const { ai, requests, events, cancelled } = await fixture();
  const ids = [];
  for (let i = 0; i < 4; i++) {
    ids.push(ai.create().id);
    ai.send(String(i));
  }
  expect(requests.length).toBe(3);
  expect(ai.running()).toBe(3);
  ai.editQueued(ai.queue()[0].id, "edited");
  events[0] = [done];
  await until(() => requests.length === 4);
  expect(requests[3].messages[0].content).toBe("edited");
  ai.send("queued");
  ai.send("interrupt");
  ai.removeQueued(ai.queue()[0].id);
  ai.sendNow(ai.queue()[0].id);
  await until(() => requests.length === 5);
  expect(cancelled).toEqual(["3"]);
  expect(requests[4].messages.at(-1)?.content).toBe("interrupt");
  expect(ai.current()?.messages[1].status).toBe("cancelled");
  expect(ai.run(ids[1])?.purpose).toBe("chat");
  await ai.shutdown();
  expect(ai.running()).toBe(0);
});

test("AI scopes authorization and approvals to the live session and the exact prompt", async () => {
  const { ai, activeId, live, requests, events, decisions } = await fixture();
  const s = ai.create();
  const first = s.targets[0];
  activeId.set("beta");
  ai.bind("beta", 3);
  ai.setMode("agent");
  const second = ai.current()!.targets[1];
  events[0] = [{ type: "authorize", requestId: "read", targetId: second.id }];
  ai.send("compare");
  await until(() => ai.pending() === 1);
  expect(requests[0].targets.map((t) => t.database)).toEqual([4, 3]);
  ai.authorize("stale", "session");
  ai.approve("read", true);
  ai.authorize("read", "session");
  ai.authorize("read", "session");
  await until(() => ai.authorized(second.id));
  expect(ai.authorized(first.id)).toBe(false);
  const tool = {
    id: "tool",
    name: "write",
    targetId: second.id,
    command: "SET x y",
    status: "pending",
  } as const;
  events[0] = [{ type: "approve", requestId: "write", tool }];
  await until(() => ai.pending() === 1);
  ai.approve("write", false);
  ai.approve("write", true);
  events[0] = [{ type: "tool", tool: { ...tool, status: "denied" } }, done];
  await until(() => !ai.running());
  expect(decisions).toEqual([
    ["0", "read", "session"],
    ["0", "write", false],
  ]);
  expect(ai.current()?.messages.at(-1)?.tools?.[0].status).toBe("denied");
  ai.revoke(second.id);
  expect(ai.authorized(second.id)).toBe(false);
  live.set([connection("alpha", 4), live()[1]]);
  expect(ai.bound(first.id)).toBe(false);
  ai.send("blocked");
  expect(requests.length).toBe(1);
  await ai.shutdown();
});

test("AI lock invalidates the queue and ignores a late start", async () => {
  const { ai, client, cancelled, status } = await fixture();
  let resolve!: (id: string) => void;
  client.start = () =>
    new Promise<string>((done) => {
      resolve = done;
    });
  ai.create();
  ai.send("in flight");
  ai.send("next");
  status.set({ ...status(), keepassUnlocked: false });
  await until(() => !ai.queue().length);
  resolve("late");
  await until(() => !ai.running());
  expect(cancelled).toEqual(["late"]);
  expect(ai.current()?.messages.at(-1)?.status).toBe("cancelled");
  expect(ai.bound(ai.current()!.targets[0].id)).toBe(false);
  await ai.shutdown();
});

test("AI compaction keeps provider provenance, original history and token counts", async () => {
  const { ai, requests, events, decisions } = await fixture();
  const original = ai.create();
  const usage = {
    inputTokens: 390,
    outputTokens: 10,
    cachedTokens: 1,
    cacheWriteTokens: 0,
    reasoningTokens: 0,
  };
  events[0] = [
    { type: "usage", usage, cost: 0 },
    { type: "delta", text: "answer" },
    done,
  ];
  ai.send("first");
  await until(() => !ai.running());
  expect(ai.context().ratio).toBe(0.8);
  expect(ai.totals()).toEqual({ usage, cost: 0 });
  ai.setModel("two", "a");
  events[1] = [{ type: "history", requestId: "transfer", providerId: "two" }];
  ai.send("second");
  await until(() => ai.pending() === 1);
  ai.authorize("transfer", "session");
  expect(decisions.length).toBe(0);
  ai.authorize("transfer", "once");
  events[1] = [{ type: "delta", text: "summary" }, done];
  events[2] = [done];
  await until(() => !ai.running());
  expect(requests.map((r) => r.purpose)).toEqual(["chat", "summary", "chat"]);
  expect(requests[2].messages.length).toBe(1);
  expect(requests[2].summary).toBe("summary");
  expect(requests[2].summaryProviders?.sort()).toEqual(["one", "two"]);
  expect(ai.current()?.messages.length).toBe(4);
  events[3] = [done];
  ai.edit(ai.current()!.messages[0].id, "edited");
  await until(() => !ai.running());
  expect(ai.current()?.summary).toBe("");
  expect(ai.current()?.id === original.id).toBe(false);
  ai.select(original.id);
  expect(ai.current()?.messages[0].content).toBe("first");
  await ai.deleteProvider("two");
  ai.send("no fallback");
  expect(requests.length).toBe(4);
  expect(ai.current()?.messages.at(-1)?.providerName).toBe("TWO");
  await ai.shutdown();
});

test("AI prunes pinned history, keeps a pending draft private on clear and checks model vision at send", async () => {
  const expired = conversation(defaultAiPreferences, [], false);
  expired.updatedAt = 1;
  expired.pinned = true;
  const { ai, writes, requests } = await fixture([expired]);
  expect(ai.sessions()).toEqual([]);
  ai.create();
  expect(
    ai.attach({
      id: "file",
      kind: "image",
      mimeType: "image/png",
      name: "x.png",
      data: "AQ==",
      size: 1,
    }),
  ).toBe(true);
  ai.setModel("two", "a");
  ai.setDraft("not sent");
  ai.send();
  expect(requests.length).toBe(0);
  expect(ai.current()?.draft).toBe("not sent");
  await ai.clearHistory();
  await ai.shutdown();
  expect(writes.some((s) => s.draft === "not sent")).toBe(false);
});

test("AI clear during initial load cannot revive persisted conversations", async () => {
  let finish!: () => void;
  const delay = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const old = conversation(defaultAiPreferences, [], false);
  const { ai } = await fixture([old], delay);
  const cleared = ai.clearHistory();
  finish();
  expect(await cleared).toBe(true);
  expect(ai.sessions().some((s) => s.id === old.id)).toBe(false);
  await ai.shutdown();
});

test("AI preserves unsent text and attachments when stopping auto-compaction", async () => {
  const { ai, events, requests } = await fixture();
  ai.create();
  events[0] = [{ type: "delta", text: "x".repeat(2000) }, done];
  ai.send("large reply");
  await until(() => !ai.running());
  ai.setDraft("still needed");
  ai.attach({
    id: "note",
    kind: "text",
    name: "x.txt",
    mimeType: "text/plain",
    data: "x",
    size: 1,
  });
  ai.send();
  await until(() => requests[1]?.purpose === "summary");
  ai.stop();
  await until(() => !ai.running());
  expect(ai.current()?.draft).toBe("still needed");
  expect(ai.attachments()[0]?.id).toBe("note");
  expect(ai.current()?.messages.length).toBe(2);
  expect(requests.length).toBe(2);
  await ai.shutdown();
});

test("AI waits for cancellation and retains unknown Redis write outcomes", async () => {
  const { ai, events, requests, client } = await fixture();
  const s = ai.create();
  ai.setMode("agent");
  await until(() => ai.bound(s.targets[0].id));
  ai.command(s.targets[0].id, "SET x y\nDEL x");
  expect(requests.length).toBe(0);
  ai.command(s.targets[0].id, "SET x y");
  await until(() => requests.length === 1);
  expect(requests[0].purpose).toBe("command");
  expect(requests[0].command).toEqual(["SET", "x", "y"]);
  let finish!: () => void;
  client.cancel = () =>
    new Promise<void>((resolve) => {
      finish = resolve;
    });
  ai.send("verify");
  ai.sendNow(ai.queue()[0].id);
  await new Promise<void>((resolve) => setTimeout(resolve, 80));
  expect(requests.length).toBe(1);
  events[0] = [
    { type: "delta", text: "stale" },
    {
      type: "tool",
      tool: {
        id: "w",
        name: "write",
        targetId: s.targets[0].id,
        command: "SET x y",
        status: "unknown",
      },
    },
    { type: "error", code: "WRITE_OUTCOME_UNKNOWN", message: "unconfirmed" },
  ];
  events[1] = [done];
  finish();
  await until(() => !ai.running());
  expect(requests.length).toBe(2);
  const reply = ai.current()!.messages[0];
  expect(reply.content).toBe("");
  expect(reply.tools?.[0].status).toBe("unknown");
  expect(reply.error).toBe("unconfirmed");
  await ai.shutdown();
});

test("AI send now preserves an interrupted prompt separately from a newer draft", async () => {
  const { ai, events, requests } = await fixture();
  ai.create();
  events[0] = [{ type: "delta", text: "x".repeat(2000) }, done];
  ai.send("first");
  await until(() => !ai.running());
  ai.attach({
    id: "note",
    kind: "text",
    name: "x.txt",
    mimeType: "text/plain",
    data: "x",
    size: 1,
  });
  ai.send("A");
  await until(() => requests[1]?.purpose === "summary");
  ai.send("B");
  ai.setDraft("C");
  events[2] = [{ type: "delta", text: "compact" }, done];
  events[3] = [done];
  ai.sendNow(ai.queue()[0].id);
  await until(() => !ai.running());
  expect(requests.length).toBe(4);
  expect(requests[3].messages.at(-1)?.content).toBe("B");
  expect(ai.current()?.draft).toBe("C");
  expect(ai.queue()[0]?.text).toBe("A");
  expect(ai.queue()[0]?.attachments[0].id).toBe("note");
  events[4] = [done];
  ai.sendNow(ai.queue()[0].id);
  await until(() => !ai.running());
  expect(requests[4].messages.at(-1)?.content).toBe("A");
  expect(ai.current()?.draft).toBe("C");
  await ai.shutdown();
});

test("AI titles and manual summaries have no tools and a flushed draft can be edited after shutdown", async () => {
  const { ai, events, requests, writes } = await fixture();
  await ai.savePreferences({
    ...ai.preferences(),
    autoTitle: true,
    autoCompact: false,
  });
  const s = ai.create();
  ai.setInstructions("answer briefly");
  ai.setParameters({ temperature: 0 });
  ai.setMode("agent");
  events[0] = [{ type: "delta", text: "response" }, done];
  events[1] = [{ type: "delta", text: "generated" }, done];
  ai.send("sample");
  await until(() => !ai.running());
  expect(ai.current()?.title).toBe("generated");
  expect(requests[0].instructions).toBe("answer briefly");
  expect(requests[0].parameters?.temperature).toBe(0);
  events[2] = [{ type: "delta", text: "manual" }, done];
  ai.compact();
  await until(() => !ai.running());
  expect(requests.map((r) => r.purpose)).toEqual(["chat", "title", "summary"]);
  expect(
    requests.slice(1).every((r) => r.mode === "ask" && r.targets.length === 0),
  ).toBe(true);
  ai.rename(s.id, "chosen");
  ai.pin(s.id, true);
  ai.create();
  expect(ai.sessions("SAMPLE")[0].title).toBe("chosen");
  expect(ai.sessions()[0].id).toBe(s.id);
  ai.select(s.id);
  expect(ai.exportSession("md").includes("response")).toBe(true);
  expect(JSON.parse(ai.exportSession("json")).summary).toBe("manual");
  ai.setDraft("before");
  await Promise.all([ai.shutdown(), ai.shutdown()]);
  expect(writes.at(-1)?.draft).toBe("before");
  ai.setMode("ask");
  events[3] = [done];
  ai.send();
  await until(() => !ai.running());
  expect(requests[3].messages.at(-1)?.content).toBe("before");
  ai.setDraft("after");
  await ai.shutdown();
  expect(writes.at(-1)?.draft).toBe("after");
});

test("AI vault lock stops active work while history and a credential-free local model remain available", async () => {
  const saved = conversation(
    { ...defaultAiPreferences, providerId: "two", model: "a" },
    [],
    false,
  );
  saved.title = "saved chat";
  saved.pinned = true;
  saved.messages = [
    { id: "q", role: "user", content: "searchable", createdAt: 1 },
  ];
  const { ai, events, status, requests, writes, probes, deleted, cancelled } =
    await fixture([saved]);
  const [local, secured] = ai.providers();
  local.baseUrl = "http://localhost:11434/v1";
  secured.hasApiKey = true;
  ai.create();
  ai.send("running");
  ai.send("queued");
  status.set({ ...status(), keepassUnlocked: false });
  await until(() => !ai.running());
  expect(cancelled).toEqual(["0"]);
  expect(ai.queue()).toEqual([]);
  expect(ai.vaultLocked()).toBe(true);
  expect(ai.providers().map((p) => p.name)).toEqual(["ONE", "TWO"]);
  expect(ai.sessions("searchable")[0].id).toBe(saved.id);
  ai.select(saved.id);
  expect(ai.locked()).toBe(true);
  expect(ai.exportSession("md").includes("searchable")).toBe(true);
  ai.setDraft("leave in draft");
  ai.send();
  expect(ai.current()?.draft).toBe("leave in draft");
  expect(requests.length).toBe(1);
  expect(await ai.listModels({ provider: local })).toEqual(["a"]);
  expect((await ai.testProvider({ provider: local }, "a")).message).toBe("ok");
  expect(probes).toEqual(["list:one", "test:one"]);
  ai.remove(saved.id);
  const temporary = ai.create(true);
  expect(ai.locked()).toBe(false);
  events[1] = [{ type: "delta", text: "local result" }, done];
  ai.send("local");
  await until(() => !ai.running());
  expect(requests[1].temporary).toBe(true);
  expect(ai.current()?.messages.at(-1)?.content).toBe("local result");
  expect(await ai.clearHistory()).toBe(true);
  expect(deleted).toEqual([saved.id, "all"]);
  expect(ai.sessions("searchable")).toEqual([]);
  expect(ai.stats()[0].requests).toBe(1);
  await ai.shutdown();
  expect(writes.some((s) => s.id === temporary.id)).toBe(false);
});

test("AI blocks locked credentials for probes and sends by provider, including header and proxy secrets", async () => {
  const { ai, status, probes, requests } = await fixture();
  status.set({ ...status(), keepassUnlocked: false });
  await tick();
  ai.create();
  const local = ai.providers()[0];
  const protectedProviders: AiProvider[] = [
    { ...local, auth: "bearer" },
    { ...local, hasApiKey: true },
    { ...local, headers: ["X-Token"] },
    { ...local, proxy: { ...local.proxy, hasPassword: true } },
  ];
  for (const secured of protectedProviders) {
    ai.providers()[0] = secured;
    expect(ai.locked()).toBe(true);
    ai.send("blocked");
    await expect(ai.testProvider({ provider: secured }, "a")).rejects.toThrow();
    await expect(ai.listModels({ provider: local })).rejects.toThrow();
  }
  ai.providers()[0] = local;
  for (const secret of [
    { apiKey: "sample" },
    { proxyPassword: "sample" },
    { headers: { "X-Test": "sample" } },
  ])
    await expect(ai.listModels({ provider: local, secret })).rejects.toThrow();
  expect(probes).toEqual([]);
  expect(requests).toEqual([]);
  expect(ai.locked()).toBe(false);
  await ai.shutdown();
});

test("AI clear removes the current chat bindings without clearing all history", async () => {
  const { ai, deleted } = await fixture();
  const other = ai.create();
  const current = ai.create();
  ai.setMode("agent");
  ai.bind("beta", 2);
  ai.setDraft("discard");
  ai.clear();
  expect(ai.current()?.mode).toBe("ask");
  expect(ai.current()?.draft).toBe("");
  expect(ai.current()?.targets).toEqual([]);
  expect(ai.sessions().some((s) => s.id === other.id)).toBe(true);
  await ai.shutdown();
  expect(deleted).toEqual([current.id]);
});
