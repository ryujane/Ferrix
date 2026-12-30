import type {
  AiAttachment,
  AiMessage,
  AiModel,
  AiPreferences,
  AiSession,
  AiTarget,
  AiUsage,
} from "./contract";

export const id = () => crypto.randomUUID();

export function conversation(
  preferences: AiPreferences,
  targets: AiTarget[],
  temporary: boolean,
): AiSession {
  const now = Date.now();
  return {
    id: id(),
    createdAt: now,
    updatedAt: now,
    title: "",
    pinned: false,
    providerId: preferences.providerId,
    model: preferences.model,
    mode: "ask",
    temporary,
    messages: [],
    targets,
    draft: "",
    draftAttachments: [],
    summary: "",
    summaryThrough: 0,
    summaryProviders: [],
    instructions: "",
    parameters: {},
  };
}

// Editing an earlier message invalidates any summary containing that message.
export function prefix(session: AiSession, length: number): AiSession {
  return {
    ...session,
    messages: session.messages.slice(0, length),
    ...(session.summaryThrough > length
      ? { summary: "", summaryThrough: 0, summaryProviders: [] }
      : {}),
  };
}

export function search(sessions: AiSession[], query = "") {
  const key = query.trim().toLowerCase();
  const matches = (value: string) => value.toLowerCase().includes(key);
  return sessions
    .filter(
      (s) =>
        !key ||
        matches(s.title) ||
        matches(s.draft) ||
        s.messages.some((m) => matches(m.content)) ||
        matches(s.summary),
    )
    .sort(
      (a, b) =>
        Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt,
    );
}

export function exportText(session: AiSession, format: "md" | "json") {
  if (format === "json") return JSON.stringify(session, null, 2);
  const parts = [`# ${session.title || session.id}`];
  for (const m of session.messages) {
    parts.push(
      `## ${m.role} · ${new Date(m.createdAt).toISOString()}`,
      m.content,
    );
    for (const file of m.attachments ?? [])
      parts.push(`- ${file.name} (${file.size} B)`);
    for (const tool of m.tools ?? [])
      parts.push(
        `### ${tool.name} · ${tool.status}`,
        tool.command,
        tool.result ?? "",
      );
    if (m.error) parts.push(m.error);
  }
  return parts.join("\n\n") + "\n";
}

export function totals(messages: AiMessage[]) {
  const usage: AiUsage = {
    inputTokens: 0,
    outputTokens: 0,
    cachedTokens: 0,
    cacheWriteTokens: 0,
    reasoningTokens: 0,
  };
  let cost = 0;
  for (const m of messages) {
    if (m.usage) {
      for (const key of Object.keys(usage) as (keyof AiUsage)[])
        usage[key] += m.usage[key];
    }
    cost += m.cost ?? 0;
  }
  const replies = messages.filter((m) => m.role === "assistant");
  return {
    usage: replies.length && replies.every((m) => m.usage) ? usage : undefined,
    cost:
      replies.length && replies.every((m) => m.cost != null) ? cost : undefined,
  };
}

export function checkAttachments(files: AiAttachment[], model?: AiModel) {
  if (files.length > 8) return "attachments";
  let total = 0;
  for (const file of files) {
    if (file.kind === "image" && model?.vision === "no") return "vision";
    if (
      file.kind === "image" &&
      !/^image\/(png|jpeg|webp|gif)$/i.test(file.mimeType)
    )
      return "attachments";
    if (file.data.length > 7 * 1024 * 1024) return "attachments";
    const size =
      file.kind === "image"
        ? Math.floor((file.data.replace(/=+$/, "").length * 3) / 4)
        : new TextEncoder().encode(file.data).length;
    total += size;
    if (
      size !== file.size ||
      size > 5 * 1024 * 1024 ||
      total > 10 * 1024 * 1024
    )
      return "attachments";
  }
}

// Use the last measured context as a baseline and estimate only the new tail.
// ASCII tends to use fewer tokens than Chinese. Images vary by model and scale.
function estimate(text: string) {
  const ascii = text.replace(/[^\x00-\x7f]/g, "").length;
  return Math.ceil(ascii / 4) + text.length - ascii;
}

export function context(
  session: AiSession | undefined,
  model: AiModel | undefined,
  instructions: string,
  draft = session?.draft ?? "",
  files = session?.draftAttachments ?? [],
) {
  const limit = model?.contextWindow ?? 0;
  const attachments = (items: AiAttachment[]) =>
    items.reduce(
      (sum, file) => sum + (file.kind === "image" ? 1024 : estimate(file.data)),
      0,
    );
  let tokens = estimate(draft) + attachments(files);
  if (session) {
    let history =
      estimate(session.summary) +
      estimate(session.instructions) +
      estimate(instructions);
    for (const m of session.messages.slice(session.summaryThrough)) {
      if (m.usage?.inputTokens) {
        history = m.usage.inputTokens + m.usage.outputTokens;
      } else {
        history += 4 + estimate(m.content) + attachments(m.attachments ?? []);
      }
    }
    tokens += history;
  }
  return { tokens, limit, ratio: limit ? tokens / limit : 0 };
}
