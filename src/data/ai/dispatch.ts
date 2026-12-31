import { signal } from "nsh";
import type { aiClient } from "./client";
import type {
  AiEvent,
  AiMessage,
  AiModel,
  AiPreferences,
  AiProvider,
  AiRequest,
  AiScope,
  AiSession,
  AiTarget,
  AiTool,
} from "./contract";
import { checkAttachments, context, id } from "./conversation";
import type { AiQueued, AiRun } from "./state-api";
import type { createTargets } from "./targets";

interface Host {
  client: typeof aiClient;
  targets: ReturnType<typeof createTargets>;
  get(sessionId: string): AiSession | undefined;
  update(sessionId: string, patch: Partial<AiSession>, save?: boolean): void;
  preferences(): AiPreferences;
  provider(s: AiSession): AiProvider | undefined;
  model(s: AiSession): AiModel | undefined;
  blocked(s: AiSession): boolean;
  fail(key: string, cause?: unknown): string;
  refreshStats(): void;
}

type Job = AiQueued & {
  sessionId: string;
  summary?: boolean;
  held?: boolean;
  command?: string[];
  targetId?: string;
};
type Task = {
  job: Job;
  view: AiRun;
  runId?: string;
  stopped?: boolean;
  cancellation?: Promise<void>;
  approved?: AiTool;
  currentConnection?: (target: AiTarget) => boolean;
  pendingTarget?: AiTarget;
  finished?: Promise<void>;
};

export function createDispatch(host: Host) {
  const { client, targets, fail, get, update } = host;
  const waiting = signal<Job[]>([]);
  const active = signal<Task[]>([]);
  const paused = new Set<string>();
  const task = (sid: string) => active().find((t) => t.job.sessionId === sid);
  const queue = (sid: string) => waiting().filter((j) => j.sessionId === sid);
  const busy = (sid: string) =>
    !!task(sid) || waiting().some((j) => j.sessionId === sid);

  function valid(s: AiSession, job: Job) {
    if (host.blocked(s)) return false;
    const model = host.model(s);
    if (!model) {
      fail("model");
      return false;
    }
    if (
      job.command
        ? s.mode !== "agent"
        : !job.summary && s.mode === "agent" && s.targets.length > 0 && model.tools === "no"
    ) {
      fail("tools");
      return false;
    }
    const issue = checkAttachments(job.attachments, model);
    if (issue) {
      fail(issue);
      return false;
    }
    if (
      !job.command &&
      model.vision === "no" &&
      s.messages
        .slice(s.summaryThrough)
        .some((m) => m.attachments?.some((a) => a.kind === "image"))
    ) {
      fail("vision");
      return false;
    }
    if (
      !job.summary &&
      s.mode === "agent" &&
      s.targets.some(
        (t) =>
          (!job.command || t.id === job.targetId) && !targets.lookup(s.id, t.id),
      )
    ) {
      fail("target");
      return false;
    }
    return true;
  }

  function publish(t: Task, patch: Partial<AiRun>) {
    t.view = { ...t.view, ...patch };
    active.set([...active()]);
  }

  async function bindTarget(t: Task, bindingId: string, target: AiTarget) {
    const sid = t.job.sessionId;
    const run = t.runId;
    const session = get(sid);
    if (!run || t.stopped || !session) return;
    if (host.blocked(session)) {
      void stop(sid);
      return;
    }
    if (!t.currentConnection?.(target)) {
      fail("target");
      void stop(sid);
      return;
    }
    // Keep the previous selection until the worker has verified the new handle.
    t.pendingTarget = target;
    await targets.bind(sid, target);
    if (t.stopped || t.runId !== run) return;
    if (!targets.bound(sid, target.id)) {
      void stop(sid);
      return;
    }
    try {
      await client.targetBound(run, bindingId);
    } catch (cause) {
      if (!t.stopped && t.runId === run) {
        fail("failed", cause);
        void stop(sid);
      }
    }
  }

  function consume(t: Task, m: AiMessage, event: AiEvent): AiMessage {
    switch (event.type) {
      case "delta":
        return { ...m, content: m.content + event.text };
      case "reasoning": {
        if (!event.text) return m;
        const reasoning = m.reasoning ?? "";
        const contentOffset = m.content.length;
        const toolCount = m.tools?.length ?? 0;
        const last = m.reasoningPositions?.at(-1);
        const next = { ...m, reasoning: reasoning + event.text };
        if (last?.contentOffset !== contentOffset || last.toolCount !== toolCount) {
          next.reasoningPositions = [
            ...(m.reasoningPositions ?? []),
            { contentOffset, reasoningOffset: reasoning.length, toolCount },
          ];
        }
        return next;
      }
      case "usage":
        return { ...m, usage: event.usage, cost: event.cost };
      case "tool": {
        if (
          event.tool.id === t.approved?.id &&
          !["pending", "running"].includes(event.tool.status)
        )
          t.approved = undefined;
        const tools = [...(m.tools ?? [])];
        const index = tools.findIndex((tool) => tool.id === event.tool.id);
        // Results may arrive out of order. Keep the first event's position.
        const contentOffset = index < 0 ? m.content.length : tools[index].contentOffset;
        tools[index < 0 ? tools.length : index] = { ...event.tool, contentOffset };
        return { ...m, tools };
      }
      case "agentModeEnabled":
        // Native cleared grants without cancelling this run. Mirror that change
        // on the originating conversation even if another chat is selected.
        void targets.revoke(t.job.sessionId, undefined, "local");
        update(t.job.sessionId, { mode: "agent" });
        break;
      case "targetSwitched": {
        const sid = t.job.sessionId;
        const session = get(sid);
        const next = t.pendingTarget;
        if (!session || !next) break;
        t.pendingTarget = undefined;
        update(sid, { targets: [next] });
        for (const old of session.targets) void targets.forget(sid, old.id);
        break;
      }
      case "bindTarget":
        void bindTarget(t, event.bindingId, event.target);
        break;
      case "agentMode":
      case "authorize":
      case "approve":
      case "budget":
      case "history":
        publish(t, { event });
        break;
      case "cancelled":
        return { ...m, status: "cancelled" };
      case "error":
        return {
          ...m,
          status: "error",
          error: event.message || fail("failed", event),
        };
      case "done":
        return { ...m, status: "done" };
    }
    return m;
  }

  function cancel(t: Task) {
    if (t.runId && !t.cancellation)
      t.cancellation = client.cancel(t.runId).catch((cause) => {
        fail("failed", cause);
      });
    return t.cancellation;
  }

  async function stream(
    t: Task,
    request: AiRequest,
    reply: AiMessage,
    visible: boolean,
  ) {
    const sid = request.sessionId;
    publish(t, { purpose: request.purpose, event: undefined });
    const show = (save: boolean) => {
      const s = get(sid);
      if (s && visible && s.messages.at(-1)?.id === reply.id)
        update(sid, { messages: [...s.messages.slice(0, -1), reply] }, save);
    };
    try {
      t.runId = await client.start(request);
      if (t.stopped) void cancel(t);
      await client.listen(t.runId, (events) => {
        for (const event of events) {
          // A write or confirmed mode switch may precede cancellation.
          if (
            t.stopped &&
            event.type !== "agentModeEnabled" &&
            event.type !== "targetSwitched" &&
            event.type !== "tool" &&
            event.type !== "error" &&
            event.type !== "done" &&
            event.type !== "cancelled"
          )
            continue;
          reply = consume(t, reply, event);
          if (reply.status !== "streaming") break;
        }
        if (reply.status === "streaming") show(false);
      });
    } catch (cause) {
      if (t.runId && !t.stopped) await cancel(t);
      if (!t.stopped)
        reply = { ...reply, status: "error", error: fail("failed", cause) };
    } finally {
      if (t.cancellation) await t.cancellation;
      t.cancellation = undefined;
      t.runId = undefined;
      t.currentConnection = undefined;
      if (t.pendingTarget) {
        void targets.forget(sid, t.pendingTarget.id);
        t.pendingTarget = undefined;
      }
      publish(t, { event: undefined });
      void targets.revoke(sid, undefined, "once");
    }
    if (t.approved && reply.status !== "done") {
      reply = consume(t, reply, {
        type: "tool",
        tool: { ...t.approved, status: "unknown" },
      });
      reply = {
        ...reply,
        status: "error",
        error: fail("failed", { code: "WRITE_OUTCOME_UNKNOWN" }),
      };
    }
    if (t.stopped && reply.status !== "error")
      reply = { ...reply, status: "cancelled" };
    if (reply.status !== "done" && reply.tools) {
      // Stopping the run or failing one read also drops its in-flight peers.
      reply = {
        ...reply,
        tools: reply.tools.map((tool) =>
          tool.risk === "read" &&
          (tool.status === "running" || tool.status === "pending")
            ? { ...tool, status: "cancelled" }
            : tool,
        ),
      };
    }
    reply = { ...reply, durationMs: Math.max(0, Date.now() - reply.createdAt) };
    show(true);
    if (!visible && reply.status === "error") fail("failed");
    return reply;
  }

  async function perform(t: Task, s: AiSession, purpose: AiRequest["purpose"]) {
    const { job } = t;
    const command = purpose === "command";
    const visible = purpose === "chat" || command;
    const model = host.model(s);
    const chatTools = purpose === "chat" && model?.tools !== "no";
    const discovery = chatTools ? targets.discovery() : undefined;
    t.currentConnection = discovery?.current;
    const selected = command
      ? s.targets.filter((target) => target.id === job.targetId)
      : !chatTools
        ? []
        : s.mode === "agent"
          ? s.targets
          : s.targets.filter((target) => targets.bound(s.id, target.id));
    const origin = {
      providerId: s.providerId,
      model: s.model,
      providerName: host.provider(s)?.name,
      modelName: model?.name,
    };
    const reply: AiMessage = {
      id: id(),
      role: "assistant",
      content: "",
      createdAt: Date.now(),
      status: "streaming",
      ...origin,
    };
    const messages = command ? [] : s.messages.slice(s.summaryThrough);
    if (visible) {
      const user: AiMessage = {
        id: id(),
        role: "user",
        content: job.text,
        createdAt: reply.createdAt,
        attachments: job.attachments,
        ...origin,
      };
      if (!command) messages.push(user);
      update(s.id, {
        messages: command
          ? [...s.messages, reply]
          : [...s.messages, user, reply],
      });
    }
    const result = await stream(
      t,
      {
        sessionId: s.id,
        temporary: s.temporary,
        providerId: s.providerId,
        model: s.model,
        purpose,
        mode: visible ? s.mode : "ask",
        targets: selected,
        connections: discovery?.connections,
        command: command ? job.command : undefined,
        messages,
        summary: command ? undefined : s.summary,
        summaryProviders: command ? undefined : s.summaryProviders,
        instructions: s.instructions,
        parameters: s.parameters,
      },
      reply,
      visible,
    );
    if (result.status !== "done" || t.stopped) return false;
    if (purpose === "summary") {
      if (!result.content.trim()) {
        fail("failed");
        return false;
      }
      const sources = new Set([...s.summaryProviders, s.providerId]);
      for (const m of messages) if (m.providerId) sources.add(m.providerId);
      update(s.id, {
        summary: result.content,
        summaryThrough: s.messages.length,
        summaryProviders: [...sources],
      });
    }
    if (purpose === "title" && !get(s.id)?.title)
      update(s.id, {
        title: result.content.trim().split("\n")[0].slice(0, 120),
      });
    return true;
  }

  async function execute(t: Task) {
    const job = t.job;
    const sid = job.sessionId;
    let s = get(sid)!;
    let consumed = false;
    let success = false;
    try {
      if (
        !job.summary &&
        (s.mode === "agent" || host.model(s)?.tools !== "no") &&
        s.targets.some((target) => targets.lookup(sid, target.id)?.ready === false)
      )
        await targets.pending(s);
      if (t.stopped || !valid(s, job)) return;
      if (
        s.mode === "agent" &&
        !job.summary &&
        s.targets.some(
          (target) =>
            (!job.command || target.id === job.targetId) &&
            !targets.bound(sid, target.id),
        )
      ) {
        fail("target");
        return;
      }
      const prefs = host.preferences();
      if (
        !job.command &&
        !job.summary &&
        prefs.autoCompact &&
        s.messages.length > s.summaryThrough &&
        context(s, host.model(s), prefs.instructions, job.text, job.attachments)
          .ratio >= 0.8
      ) {
        if (!(await perform(t, s, "summary")) || t.stopped) return;
        s = get(sid)!;
      }
      consumed = true;
      success = await perform(
        t,
        s,
        job.command ? "command" : job.summary ? "summary" : "chat",
      );
      const latest = get(sid);
      if (
        success &&
        !t.stopped &&
        latest &&
        !job.command &&
        !job.summary &&
        !s.messages.length &&
        !latest.title &&
        host.preferences().autoTitle
      )
        await perform(t, latest, "title");
    } catch (cause) {
      fail("failed", cause);
    } finally {
      if (!success && !t.stopped) paused.add(sid);
      const latest = get(sid);
      if (!consumed && !job.command && !job.summary && latest) {
        if (!latest.draft && !latest.draftAttachments.length)
          update(sid, { draft: job.text, draftAttachments: job.attachments });
        else {
          // Do not overwrite a newer draft or automatically dispatch the
          // interrupted message behind an explicitly prioritized one.
          waiting.set([...waiting(), { ...job, held: true }]);
        }
      }
      active.set(active().filter((entry) => entry !== t));
      if (!s.temporary && consumed) host.refreshStats();
      pump();
    }
  }

  // The slot belongs to the whole turn, including any summary/title requests.
  // Even a late start must be cancelled before its slot can be reused.
  function pump() {
    while (active().length < 3) {
      const job = waiting().find(
        (j) => !j.held && !task(j.sessionId) && !paused.has(j.sessionId),
      );
      if (!job) break;
      waiting.set(waiting().filter((j) => j !== job));
      if (!get(job.sessionId)) continue;
      const t: Task = {
        job,
        view: {
          purpose: job.command ? "command" : job.summary ? "summary" : "chat",
        },
      };
      active.set([...active(), t]);
      t.finished = execute(t);
    }
  }

  function submit(s: AiSession, input: Omit<Job, "sessionId" | "id">) {
    const job: Job = { ...input, id: id(), sessionId: s.id };
    if (!valid(s, job)) return false;
    if ((job.summary || job.command) && (busy(s.id) || active().length >= 3)) {
      fail("busy");
      return false;
    }
    if (!queue(s.id).length) paused.delete(s.id);
    waiting.set([...waiting(), job]);
    pump();
    return true;
  }

  function stop(sid: string, discard = false) {
    if (discard) {
      waiting.set(waiting().filter((j) => j.sessionId !== sid));
      paused.delete(sid);
    } else if (queue(sid).length || task(sid)) paused.add(sid);
    const t = task(sid);
    if (!t || t.stopped) return t?.finished;
    t.stopped = true;
    publish(t, { event: undefined });
    if (t.runId) void cancel(t);
    return t.finished;
  }

  function sendNow(sid: string, jobId: string) {
    const job = queue(sid).find((j) => j.id === jobId);
    if (!job || !valid(get(sid)!, job)) return;
    void stop(sid);
    paused.delete(sid);
    waiting.set([
      { ...job, held: false },
      ...waiting().filter((j) => j !== job),
    ]);
    pump();
  }

  async function decide(
    sid: string,
    requestId: string,
    answer: AiScope | boolean | "resume" | "agent",
  ) {
    const t = task(sid);
    const event = t?.view.event;
    if (!t?.runId || t.stopped || !event || event.requestId !== requestId)
      return;
    const session = get(sid);
    if (!session || host.blocked(session)) return;
    const run = t.runId;
    try {
      if (
        event.type === "agentMode" &&
        session.mode === "ask" &&
        (answer === "deny" || answer === "agent")
      ) {
        publish(t, { event: undefined });
        await client.authorize(run, requestId, answer);
      } else if (
        event.type === "approve" &&
        session.mode === "agent" &&
        typeof answer === "boolean"
      ) {
        publish(t, { event: undefined });
        if (answer && event.tool.risk !== "read") t.approved = event.tool;
        await client.approve(run, requestId, answer);
      } else if (event.type === "budget" && answer === "resume") {
        publish(t, { event: undefined });
        await client.resume(run, requestId);
      } else if (
        (event.type === "authorize" || event.type === "history") &&
        typeof answer === "string" &&
        answer !== "resume" &&
        answer !== "agent" &&
        !(event.type === "history" && answer === "session")
      ) {
        publish(t, { event: undefined });
        await client.authorize(run, requestId, answer);
        if (
          event.type === "authorize" &&
          answer !== "deny" &&
          !t.stopped &&
          t.runId === run
        )
          targets.grant(sid, event.targetId, answer === "once");
      }
    } catch (cause) {
      if (!t.stopped && t.runId === run) {
        fail("failed", cause);
        void stop(sid);
      }
    }
  }

  return {
    busy,
    submit,
    stop,
    sendNow,
    decide,
    queue,
    running: () => active().length,
    pending: () => active().filter((t) => t.view.event).length,
    run: (sid: string) => task(sid)?.view,
    editQueued(sid: string, jobId: string, text: string) {
      if (text.trim())
        waiting.set(
          waiting().map((j) =>
            j.sessionId === sid && j.id === jobId ? { ...j, text } : j,
          ),
        );
    },
    removeQueued(sid: string, jobId: string) {
      waiting.set(
        waiting().filter((j) => j.sessionId !== sid || j.id !== jobId),
      );
    },
  };
}
