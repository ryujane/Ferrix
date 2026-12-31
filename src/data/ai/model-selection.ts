import type { AiPreferences, AiProvider, AiSession } from "./contract";

// History is sorted by pin status, and a conversation can use several models.
export function modelUsage(sessions: AiSession[]) {
  const used = new Map<string, Map<string, number>>();
  function record(provider: string, model: string, time: number) {
    if (!provider || !model) return;
    let entries = used.get(provider);
    if (!entries) {
      entries = new Map();
      used.set(provider, entries);
    }
    if (time > (entries.get(model) ?? -1)) entries.set(model, time);
  }
  for (const session of sessions) {
    record(session.providerId, session.model, session.updatedAt);
    for (const message of session.messages) {
      if (message.providerId && message.model)
        record(message.providerId, message.model, message.createdAt);
    }
  }
  return used;
}

export function defaultModel(
  providers: AiProvider[],
  preferences: AiPreferences,
  sessions: AiSession[],
) {
  const preferred = providers.find(
    (p) => p.enabled && p.id === preferences.providerId,
  );
  if (preferred?.models.some((m) => m.enabled && m.id === preferences.model))
    return { providerId: preferred.id, model: preferences.model };

  const used = modelUsage(sessions);
  let selected: Pick<AiSession, "providerId" | "model"> | undefined;
  let latest = -1;
  for (const provider of providers) {
    if (!provider.enabled) continue;
    const times = used.get(provider.id);
    for (const model of provider.models) {
      if (!model.enabled) continue;
      const time = times?.get(model.id) ?? -1;
      if (!selected || time > latest) {
        selected = { providerId: provider.id, model: model.id };
        latest = time;
      }
      if (!used.size) return selected;
    }
  }
  return selected;
}
