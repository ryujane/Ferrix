import type {
  AiParameters,
  AiProvider,
  AiSession,
} from "../../data/ai/contract";

export const commands = [
  "new",
  "clear",
  "compact",
  "model",
  "ask",
  "agent",
  "export",
  "settings",
  "help",
] as const;
export type Command = (typeof commands)[number];

// A slash acts on the whole draft. Never interpret a path in a longer prompt
// as a command, or part of an email address as a Redis reference.
export function trigger(text: string, cursor: number) {
  // AppKit can move the caret before delivering a submit event.
  const before = text.slice(0, cursor);
  if (/^\/[^/\n]*$/.test(text))
    return {
      kind: "command",
      start: 0,
      query: text.slice(1).trim().toLowerCase(),
    } as const;
  const match = /(?:^|\s)@([^\s@]*)$/.exec(before);
  if (!match || (cursor < text.length && !/\s/.test(text[cursor]))) return;
  return {
    kind: "reference",
    start: before.length - match[1].length - 1,
    query: match[1].toLowerCase(),
  } as const;
}

export function groupHistory(sessions: AiSession[], now = new Date()) {
  const day = (offset: number) =>
    new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() - offset,
    ).getTime();
  const today = day(0),
    yesterday = day(1),
    week = day(6);
  const groups: Record<string, AiSession[]> = {
    pinned: [],
    today: [],
    yesterday: [],
    week: [],
    earlier: [],
  };
  for (const s of sessions) {
    const key = s.pinned
      ? "pinned"
      : s.updatedAt >= today
        ? "today"
        : s.updatedAt >= yesterday
          ? "yesterday"
          : s.updatedAt >= week
            ? "week"
            : "earlier";
    groups[key].push(s);
  }
  return Object.entries(groups).filter(([, items]) => items.length);
}

export function modelGroups(
  providers: AiProvider[],
  sessions: AiSession[],
  search: string,
) {
  const query = search.trim().toLowerCase();
  const groups = providers
    .filter((p) => p.enabled)
    .map((p) => ({
      name: p.name,
      items: p.models
        .filter(
          (m) =>
            m.enabled &&
            [p.name, m.id, m.name].some((s) => s.toLowerCase().includes(query)),
        )
        .map((model) => ({ providerId: p.id, provider: p.name, model })),
    }))
    .filter((g) => g.items.length);
  const used = new Map<string, Map<string, number>>();
  function record(provider: string, model: string, time: number) {
    const entries = used.get(provider) ?? new Map<string, number>();
    entries.set(model, Math.max(time, entries.get(model) ?? 0));
    used.set(provider, entries);
  }
  // Chat sorting includes pinned conversations. Consider earlier models in
  // the same chat, keeping identical model IDs on different providers apart.
  for (const session of sessions) {
    record(session.providerId, session.model, session.updatedAt);
    for (const message of session.messages) {
      if (message.providerId && message.model)
        record(message.providerId, message.model, message.createdAt);
    }
  }
  const recent = groups
    .flatMap((g) => g.items)
    .map((item) => ({
      item,
      time: used.get(item.providerId)?.get(item.model.id),
    }))
    .filter((entry) => entry.time !== undefined)
    .sort((a, b) => b.time! - a.time!)
    .slice(0, 4)
    .map((entry) => entry.item);
  return { groups, recent };
}

export function databaseNumber(value: string) {
  const db = Number(value.trim());
  return /^\d+$/.test(value.trim()) && db <= 2147483647 ? db : undefined;
}

export const numericKeys = [
  "temperature",
  "topP",
  "maxTokens",
  "thinkingBudget",
] as const;
export type Numbers = Record<(typeof numericKeys)[number], string>;

export function parseNumbers(
  fields: Numbers,
  anthropic: boolean,
): AiParameters | undefined {
  const result: AiParameters = {};
  for (const key of numericKeys) {
    const raw = fields[key].trim();
    if (!raw) continue;
    const value = Number(raw);
    const integer = key === "maxTokens" || key === "thinkingBudget";
    const max = integer
      ? 0xffffffff
      : key === "temperature" && !anthropic
        ? 2
        : 1;
    if (
      !/^(?:\d+\.?\d*|\.\d+)$/.test(raw) ||
      value > max ||
      (integer && (!Number.isInteger(value) || value < 1))
    )
      return;
    result[key] = value;
  }
  return result;
}
