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
import { conversation, messageSections } from "./conversation";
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
async function fixture(
  sessions: AiSession[] = [],
  delayLoad?: Promise<void>,
  preferred = "one",
) {
  const requests: AiRequest[] = [],
    writes: AiSession[] = [],
    cancelled: string[] = [];
  const decisions: unknown[][] = [];
  const bindings: string[][] = [];
  const events: AiEvent[][] = [];
  const probes: string[] = [],
    deleted: string[] = [];
  const snapshot: AiSnapshot = {
    providers: [provider("one"), provider("two")],
    sessions,
    stats: [{ providerId: "one", model: "a", requests: 1, period: "total" }],
    usageTrend: [],
    preferences: {
      ...defaultAiPreferences,
      providerId: preferred,
      model: preferred ? "a" : "",
      autoTitle: false,
      historyDays: 7,
    },
  };
  const unexpected = async (): Promise<never> => {
    throw new Error("unexpected native call");
  };
  const client = {
    cachedModels: unexpected,
    saveProvider: unexpected,
    resetStats: unexpected,
    importData: unexpected,
    exportData: unexpected,
    saveFile: unexpected,
    readAttachment: unexpected,
    listModels: async ({ provider }) => {
      probes.push("list:" + provider.id);
      return [{ id: "a", contextWindow: 64000 }];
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
    listen: async (runId, onEvents) => {
      const index = Number(runId);
      for (;;) {
        while (!events[index]?.length) await tick();
        const batch = events[index].splice(0);
        onEvents(batch);
        const last = batch.at(-1)?.type;
        if (last === "done" || last === "cancelled" || last === "error") return;
      }
    },
    cancel: async (runId) => {
      cancelled.push(runId);
      events[Number(runId)] = [{ type: "cancelled" }];
    },
    bind: async () => {},
    targetBound: async (runId, bindingId) => {
      events[Number(runId)] = [{ type: "targetSwitched" }];
      bindings.push([runId, bindingId]);
    },
    unbind: async () => {},
    release: async () => {},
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
    bindings,
    probes,
    deleted,
    live,
    activeId,
    status,
    client,
  };
}

const done: AiEvent = { type: "done" };

function ttlResult(targetId: string): AiEvent {
  return {
    type: "tool",
    tool: {
      id: "ttl",
      name: "redis_read",
      command: "TTL demo",
      targetId,
      risk: "read",
      status: "done",
      result: "42",
    },
  };
}

test("AI automatic model uses recent available history across providers even during loading", async () => {
  const now = Date.now();
  const older = conversation({ providerId: "one", model: "a" }, [], false);
  older.updatedAt = now - 5000;
  older.pinned = true;
  const newer = conversation({ providerId: "removed", model: "a" }, [], false);
  newer.messages = [
    {
      id: "reply",
      role: "assistant",
      content: "ok",
      providerId: "two",
      model: "a",
      createdAt: now - 1000,
    },
  ];
  const { ai, events, requests } = await fixture([older, newer], tick(), "");
  expect(ai.loading()).toBe(true);
  ai.ensure();
  ai.setDraft("keep this prompt");
  await until(() => !ai.loading());
  expect(ai.current()?.providerId).toBe("two");
  expect(ai.current()?.model).toBe("a");
  expect(ai.current()?.draft).toBe("keep this prompt");
  events.push([done]);
  ai.send();
  await until(() => !ai.running());
  expect(requests[0].providerId).toBe("two");
  expect(ai.create().providerId).toBe("two");
  ai.select(newer.id);
  expect(ai.current()?.providerId).toBe("removed");
  expect(ai.model()).toBe(undefined);
  await ai.shutdown();
});

test("AI automatic model starts with the first enabled choice and skips disabled entries", async () => {
  const { ai } = await fixture([], undefined, "");
  expect(ai.ensure().providerId).toBe("one");
  const [first, second] = ai.providers();
  first.models[0].enabled = false;
  expect(ai.create().providerId).toBe("two");
  second.enabled = false;
  expect(ai.create().model).toBe("");
  expect(ai.model()).toBe(undefined);
  await ai.shutdown();
});

test("AI automatic model respects a valid starred override and skips a missing one", async () => {
  const recent = conversation({ providerId: "two", model: "a" }, [], false);
  recent.draft = "unfinished";
  const { ai } = await fixture([recent]);
  expect(ai.create().providerId).toBe("one");
  ai.select(recent.id);
  await ai.savePreferences({ ...ai.preferences(), providerId: "gone" });
  expect(ai.create().providerId).toBe("two");
  await ai.shutdown();
});

test("AI history excludes empty composers on open, new chat and clear", async () => {
  const old = conversation(defaultAiPreferences, [], false);
  const { ai, requests, writes, events } = await fixture([old]);
  const initial = ai.ensure();
  expect(ai.current()?.id).toBe(initial.id);
  expect(ai.sessions()).toEqual([]);
  ai.setModel("two", "a");
  ai.setMode("agent");
  ai.setDraft("  ");
  await ai.shutdown();
  expect(writes).toEqual([]);
  expect(requests).toEqual([]);
  const next = ai.create();
  expect(ai.sessions()).toEqual([]);
  events.push([done]);
  ai.send("first question");
  await until(() => !ai.running());
  ai.create();
  expect(ai.sessions().map((s) => s.id)).toEqual([next.id]);
  await ai.clearHistory();
  expect(ai.sessions()).toEqual([]);
  expect(ai.current()?.messages).toEqual([]);
  await ai.shutdown();
});

test("AI history keeps drafts and attachments until the last content is removed", async () => {
  const { ai, writes, deleted } = await fixture();
  const s = ai.ensure();
  ai.setDraft("unfinished");
  ai.create();
  expect(ai.sessions("unfinished").map((item) => item.id)).toEqual([s.id]);
  ai.select(s.id);
  ai.setDraft("");
  ai.attach({
    id: "file",
    kind: "text",
    mimeType: "text/plain",
    name: "x.txt",
    data: "x",
    size: 1,
  });
  await ai.shutdown();
  expect(ai.sessions().map((item) => item.id)).toEqual([s.id]);
  expect(writes.at(-1)?.draftAttachments[0].id).toBe("file");
  ai.detach("file");
  await ai.shutdown();
  expect(ai.sessions()).toEqual([]);
  expect(deleted).toEqual([s.id]);
});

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
  expect(requests[0].targets).toEqual(s.targets);
  expect(requests[0].temporary).toBe(true);
  expect(ai.totals().cost).toBe(undefined);
  ai.branch(ai.current()!.messages[1].id);
  expect(ai.current()?.temporary).toBe(true);
  ai.remove(s.id);
  await ai.shutdown();
  expect(writes).toEqual([]);
});

test("AI Ask discovers online connections but only sends live bindings as targets", async () => {
  const { ai, requests, events, live, activeId } = await fixture();
  activeId.set(undefined);
  ai.create();
  events.push([done]);
  ai.send("What is a TTL?");
  await until(() => !ai.running());
  expect(requests[0].targets).toEqual([]);
  expect(requests[0].connections?.map((c) => c.name)).toEqual(["alpha", "beta"]);
  ai.bind("alpha", 4);
  ai.bind("beta", 0);
  live.set([live()[1]]);
  const beta = ai.current()!.targets[1];
  events[1] = [ttlResult(beta.id), done];
  ai.send("Check TTL on beta");
  await until(() => !ai.running());
  expect(requests[1].targets).toEqual([beta]);
  expect(ai.current()?.messages.at(-1)?.tools?.[0].targetId).toBe(beta.id);
  ai.model()!.tools = "no";
  events[2] = [done];
  ai.send("Explain that");
  await until(() => !ai.running());
  expect(requests[2].targets).toEqual([]);
  expect(requests[2].connections).toBe(undefined);
  await ai.shutdown();
});

test("AI Ask reads directly from a newly selected database without switching modes", async () => {
  const { ai, requests, activeId, events, decisions, bindings } = await fixture();
  activeId.set(undefined);
  ai.create();
  const target = { id: "db", connectionId: "alpha", name: "alpha", generation: "1", database: 4 };
  events[0] = [{ type: "bindTarget", bindingId: "bind", target }];
  ai.send("Inspect alpha");
  await until(() => ai.current()?.targets[0]?.id === target.id);
  expect(requests[0].targets).toEqual([]);
  expect(bindings).toEqual([["0", "bind"]]);
  expect(ai.bound(target.id)).toBe(true);
  events[0] = [ttlResult(target.id)];
  await until(() => !!ai.current()?.messages.at(-1)?.tools?.length);
  expect(ai.pending()).toBe(0);
  expect(ai.current()?.messages.at(-1)?.tools?.[0].result).toBe("42");
  events[0] = [done];
  await until(() => !ai.running());
  expect(ai.current()?.mode).toBe("ask");
  expect(decisions).toEqual([]);
  expect(activeId()).toBe(undefined);
  await ai.shutdown();
});

test("AI Agent reads after binding and cancels a switch to a replacement connection", async () => {
  const { ai, requests, events, decisions, activeId, live, bindings, cancelled } =
    await fixture();
  activeId.set(undefined);
  const chat = ai.create();
  events[0] = [{ type: "agentMode", requestId: "mode", reason: "Inspect beta" }];
  ai.send("Inspect beta DB 3");
  await until(() => ai.pending() === 1);
  ai.enableAgent("mode");
  const target = { id: "new", connectionId: "beta", name: "beta", generation: "1", database: 3 };
  const bind = { type: "bindTarget", bindingId: "bind", target } as const;
  ai.create();
  events[0] = [{ type: "agentModeEnabled" }, bind];
  await until(() => ai.sessions().some((s) => s.id === chat.id && s.targets[0]?.id === target.id));
  expect(bindings).toEqual([["0", "bind"]]);
  expect(ai.pending()).toBe(0);
  expect(ai.current()?.targets).toEqual([]);
  ai.select(chat.id);
  expect(ai.current()?.targets).toEqual([target]);
  expect(ai.bound(target.id)).toBe(true);
  expect(activeId()).toBe(undefined);
  events[0] = [ttlResult(target.id), done];
  await until(() => !ai.running());
  expect(ai.current()?.messages.at(-1)?.tools?.[0].result).toBe("42");
  expect(decisions).toEqual([["0", "mode", "agent"]]);
  ai.send("Switch to alpha");
  await until(() => requests.length === 2);
  expect(requests[1].targets).toEqual([target]);
  live.set([connection("alpha", 4), live()[1]]);
  events[1] = [{ ...bind, target: { ...target, id: "stale", connectionId: "alpha", name: "alpha" } }];
  await until(() => !ai.running());
  expect(ai.current()?.targets).toEqual([target]);
  expect(bindings).toEqual([["0", "bind"]]);
  expect(cancelled).toEqual(["1"]);
  ai.unbind(target.id);
  live.set([]);
  ai.model()!.tools = "no";
  events[2] = [{ type: "delta", text: "Plain chat" }, done];
  ai.send("What is a TTL?");
  await until(() => !ai.running());
  expect(ai.current()?.messages.at(-1)?.content).toBe("Plain chat");
  expect(requests[2].connections).toBe(undefined);
  await ai.shutdown();
});

test("AI publishes all received text while awaiting the rest of the response", async () => {
  const { ai, client, writes } = await fixture();
  let emit!: (events: AiEvent[]) => void;
  client.listen = (_, onEvents) =>
    new Promise<void>((resolve) => {
      emit = (batch) => {
        onEvents(batch);
        if (batch.at(-1)?.type === "done") resolve();
      };
    });
  ai.create();
  ai.send("TTL?");
  await until(() => !!emit);
  const reply = () => ai.current()?.messages.at(-1);
  emit([{ type: "delta", text: "剩余" }, { type: "delta", text: "时间" }]);
  expect(reply()?.content).toBe("剩余时间");
  expect(reply()?.status).toBe("streaming");
  emit([{ type: "delta", text: "（秒）" }, done]);
  await until(() => !ai.running());
  expect(reply()?.content).toBe("剩余时间（秒）");
  expect(reply()?.status).toBe("done");
  await ai.shutdown();
  expect(writes.at(-1)?.messages.at(-1)?.content).toBe("剩余时间（秒）");
});

test("AI keeps tool calls between text fragments in start order after saving", async () => {
  const { ai, events, writes } = await fixture();
  ai.create();
  const read = { name: "redis_read", targetId: "db", status: "running" } as const;
  const first = { ...read, id: "one", command: "TTL k" };
  const second = { ...read, id: "two", command: "TYPE k" };
  events[0] = [
    { type: "delta", text: "检查𠮷" },
    { type: "reasoning", text: "查" },
    { type: "reasoning", text: "类型" },
    { type: "tool", tool: first },
    { type: "tool", tool: second },
    { type: "tool", tool: { ...second, status: "done", result: "string" } },
    { type: "reasoning", text: "等" },
    { type: "tool", tool: { ...first, status: "done", result: "42" } },
    { type: "reasoning", text: "待完成" },
    { type: "delta", text: "再次查询" },
    { type: "tool", tool: { ...read, id: "three", command: "GET k", status: "done" } },
    { type: "delta", text: "结束" },
    done,
  ];
  ai.send("check");
  await until(() => !ai.running());
  const order = (text: string) => text.match(/检查𠮷|TTL k|TYPE k|再次查询|GET k|结束/g);
  const expected = ["检查𠮷", "TTL k", "TYPE k", "再次查询", "GET k", "结束"];
  expect(order(ai.exportSession("md"))).toEqual(expected);
  await ai.shutdown();
  const saved = writes.at(-1)!;
  const restored = await fixture([saved]);
  restored.ai.select(saved.id);
  expect(order(restored.ai.exportSession("md"))).toEqual(expected);
  const reply = restored.ai.current()!.messages.at(-1)!;
  expect(reply.content).toBe("检查𠮷再次查询结束");
  const parts = messageSections(reply.tools, reply.reasoningPositions).flatMap((section) => [
    section.reasoningStart === undefined ? "" : reply.reasoning?.slice(section.reasoningStart, section.reasoningEnd),
    ...(section.tools ?? []).map((tool) => tool.command),
    reply.content.slice(section.start, section.end),
  ]);
  expect(parts.filter(Boolean)).toEqual([
    "检查𠮷", "查类型", "TTL k", "TYPE k", "等待完成", "再次查询", "GET k", "结束",
  ]);
  await restored.ai.shutdown();
});

test("AI stop preserves text received before cancellation", async () => {
  const { ai, events } = await fixture();
  ai.create();
  const read = {
    name: "redis_read",
    command: "TTL demo",
    risk: "read",
    targetId: ai.current()!.targets[0].id,
  } as const;
  events[0] = [
    { type: "delta", text: "first" },
    { type: "tool", tool: { ...read, id: "one", status: "running" } },
    { type: "tool", tool: { ...read, id: "two", status: "running" } },
    { type: "tool", tool: { ...read, id: "two", status: "done", result: "42" } },
  ];
  ai.send("TTL?");
  await until(() => !!ai.current()?.messages.at(-1)?.content);
  ai.stop();
  await until(() => !ai.running());
  const reply = ai.current()?.messages.at(-1);
  expect(reply?.content).toBe("first");
  expect(reply?.status).toBe("cancelled");
  expect(reply?.tools?.map((t) => t.status)).toEqual(["cancelled", "done"]);
  expect(reply?.tools?.[1].result).toBe("42");
  await ai.shutdown();
});

test("AI runs three sessions, edits waiting work and interrupts a stream only by explicit choice", async () => {
  const { ai, requests, events, cancelled } = await fixture();
  const ids: string[] = [];
  for (let i = 0; i < 4; i++) {
    ids.push(ai.create().id);
    ai.send(String(i));
  }
  await until(() => requests.length === 3);
  expect(ai.running()).toBe(3);
  expect(ai.sessions().some((s) => s.id === ids[3])).toBe(true);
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

test("AI changes only the requesting chat after a confirmed Agent switch", async () => {
  const { ai, requests, events, decisions, cancelled } = await fixture();
  const s = ai.create();
  const targetId = s.targets[0].id;
  events[0] = [
    ttlResult(targetId),
    { type: "agentMode", requestId: "mode", reason: "Set a key" },
  ];
  ai.send("Check TTL then set a key");
  await until(() => ai.pending() === 1);
  ai.approve("mode", true);
  ai.authorize("mode", "once");
  ai.enableAgent("mode");
  ai.enableAgent("mode");
  expect(ai.current()?.mode).toBe("ask");
  expect(decisions).toEqual([["0", "mode", "agent"]]);
  ai.create();
  events[0] = [{ type: "agentModeEnabled" }, done];
  await until(() => !ai.running());
  expect(ai.current()?.mode).toBe("ask");
  ai.select(s.id);
  expect(ai.current()?.mode).toBe("agent");
  expect(ai.bound(targetId)).toBe(true);
  expect(requests.length).toBe(1);
  expect(cancelled).toEqual([]);
  await ai.shutdown();
});

test("AI reads bound targets directly and scopes each write approval to its prompt", async () => {
  const { ai, activeId, live, requests, events, decisions } = await fixture();
  const s = ai.create();
  const first = s.targets[0];
  activeId.set("beta");
  ai.bind("beta", 3);
  ai.setMode("agent");
  const second = ai.current()!.targets[1];
  const tool = {
    id: "tool",
    name: "write",
    targetId: second.id,
    command: "SET x y",
    risk: "write",
    status: "pending",
  } as const;
  events[0] = [ttlResult(first.id), { type: "approve", requestId: "write", tool }];
  ai.send("Check TTL and update beta");
  await until(() => ai.pending() === 1);
  expect(requests[0].targets).toEqual([first, second]);
  expect(ai.current()?.messages.at(-1)?.tools?.[0].result).toBe("42");
  ai.approve("stale", true);
  ai.authorize("write", "once");
  ai.approve("write", false);
  ai.approve("write", true);
  const next = { ...tool, id: "next", command: "SET z w" };
  events[0] = [
    { type: "tool", tool: { ...tool, status: "denied" } },
    { type: "approve", requestId: "next", tool: next },
  ];
  await until(() => ai.pending() === 1);
  ai.approve("write", true);
  expect(decisions).toEqual([["0", "write", false]]);
  ai.approve("next", true);
  events[0] = [{ type: "tool", tool: { ...next, status: "done" } }, done];
  await until(() => !ai.running());
  expect(decisions).toEqual([
    ["0", "write", false],
    ["0", "next", true],
  ]);
  expect(ai.current()?.messages.at(-1)?.tools?.map((t) => t.status)).toEqual([
    "done", "denied", "done",
  ]);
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
  await until(() => !!resolve);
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
  ai.enableAgent("transfer");
  ai.authorize("stale", "once");
  expect(decisions.length).toBe(0);
  ai.authorize("transfer", "once");
  ai.authorize("transfer", "deny");
  expect(decisions).toEqual([["1", "transfer", "once"]]);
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
  old.draft = "saved draft";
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

test("AI manual reads use only the selected live binding and stop working after unbind", async () => {
  const { ai, events, requests, decisions } = await fixture();
  ai.create();
  ai.bind("beta", 3);
  ai.setMode("agent");
  const beta = ai.current()!.targets[1];
  await until(() => ai.bound(beta.id));
  events[0] = [ttlResult(beta.id), done];
  ai.command(beta.id, "TTL demo");
  await until(() => !ai.running());
  expect(requests[0].purpose).toBe("command");
  expect(requests[0].command).toEqual(["TTL", "demo"]);
  expect(requests[0].targets).toEqual([beta]);
  expect(ai.current()?.messages.at(-1)?.tools?.[0].result).toBe("42");
  expect(decisions).toEqual([]);
  ai.unbind(beta.id);
  expect(ai.bound(beta.id)).toBe(false);
  ai.command(beta.id, "TTL demo");
  expect(requests.length).toBe(1);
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
    requests.slice(1).every((r) => r.mode === "ask" && r.targets.length === 0 && !r.connections),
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
  await until(() => requests.length === 1);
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
  expect(await ai.listModels({ provider: local })).toEqual([
    { id: "a", contextWindow: 64000 },
  ]);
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
  const other = conversation(defaultAiPreferences, [], false);
  other.draft = "keep this draft";
  const { ai, deleted } = await fixture([other]);
  const current = ai.create();
  ai.setMode("agent");
  ai.bind("beta", 2);
  ai.setDraft("discard");
  await ai.shutdown();
  ai.clear();
  expect(ai.current()?.mode).toBe("ask");
  expect(ai.current()?.draft).toBe("");
  expect(ai.current()?.targets).toEqual([]);
  expect(ai.sessions().map((s) => s.id)).toEqual([other.id]);
  await ai.shutdown();
  expect(deleted).toEqual([current.id]);
});
