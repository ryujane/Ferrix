import { cleanup, signal, untracked } from "nsh";
import type { RedisSession } from "ferrix/native";
import { translateDynamic } from "../../i18n";
import type { ConnectionHub } from "../connections/connection-state";
import { aiClient } from "./client";
import type { AiAttachment, AiTarget } from "./contract";
import type { AiState } from "./state-api";
import { parseAiCommand } from "./command";

export const actionT = (key: string, values?: Record<string, unknown>) =>
  translateDynamic(`ai.actions.${key}`, values);

type Reference = { id: string; label: string; add: () => void };
type Source = () => Reference[];
type ConsoleDraft = (database?: number, command?: string) => boolean;
type Session = Pick<RedisSession, "getInfo">;
type Options = {
  ai: Pick<AiState, "preferences" | "quick" | "target" | "bound">;
  hub: Pick<ConnectionHub, "live" | "activeId">;
  openKey: (connectionId: string, database: number, key: Uint8Array) => void;
  openConsole: () => void;
  error: (message: string) => void;
};

// Only projected, local observations are accepted. Never serialize a connection
// config, native handle or tab here. Redact the entire source before clipping.
export function createAiContext(options: Options) {
  const { ai, hub, error } = options;
  const sources = signal<Source[]>([]);
  const consoles = new Map<Session, ConsoleDraft>();

  function quick(title: string, data: object, prompt?: string, selectionSource?: string) {
    try {
      const { redactFields, redactKeys } = ai.preferences();
      const content = JSON.stringify(data);
      if (content.length > 256 * 1024 || (selectionSource?.length ?? 0) > 256 * 1024) {
        error(actionT("tooLarge"));
        return;
      }
      // An excerpt may omit the sensitive field name that identifies a secret.
      if (selectionSource) {
        const source = aiClient.redact(selectionSource, redactFields, redactKeys);
        // The native preview canonicalizes JSON even when nothing was masked.
        if (!source || source.includes("[REDACTED]")) {
          error(actionT("sensitive"));
          return;
        }
      }
      const cleaned = aiClient.redact(content, redactFields, redactKeys);
      if (!cleaned) throw new Error();
      // AttachmentList shows 8192 UTF-16 units. Never attach an unseen tail.
      const suffix = "\n" + actionT("clipped");
      const text = cleaned.length > 8192
        ? cleaned.slice(0, 8192 - suffix.length).replace(/[\ud800-\udbff]$/, "") + suffix
        : cleaned;
      const attachment: AiAttachment = {
        id: crypto.randomUUID(),
        name: actionT(title),
        mimeType: "text/plain",
        kind: "text",
        data: text,
        size: new TextEncoder().encode(text).length,
      };
      ai.quick(prompt ? actionT(prompt) : "", [attachment]);
      return true;
    } catch {
      error(actionT("previewFailed"));
    }
  }

  function references(): Reference[] {
    const connections = hub.live().flatMap(({ session, name, id }) => {
      const { closed, database, mode } = session.getInfo();
      if (closed) return [];
      return [{
        id: "connection-" + id,
        label: `${name} · DB${database}`,
        add: () => quick("connection", { connection: name, database, mode }),
      }];
    });
    return [...connections, ...sources().flatMap((source) => source())];
  }

  // A historical target must never fall back to the currently visible session.
  function resolve(target?: AiTarget) {
    const id = target ? target.connectionId : hub.activeId();
    const live = hub.live().find((item) => item.id === id);
    const info = live?.session.getInfo();
    if (!info || info.closed) return;
    if (target) {
      const bound = ai.target(target.id);
      if (!bound || !ai.bound(target.id) ||
          bound.connectionId !== target.connectionId ||
          bound.database !== target.database ||
          bound.generation !== target.generation ||
          info.generation !== target.generation) return;
    }
    return live;
  }

  function onOpenKey(target: AiTarget, key: string) {
    const live = resolve(target);
    if (!live || !target || /[\ud800-\udfff]/u.test(key))
      return error(actionT("stale"));
    options.openKey(live.id, target.database, new TextEncoder().encode(key));
  }

  function showConsole(target?: AiTarget, command?: string) {
    const live = resolve(target);
    if (!live) return error(actionT("stale"));
    if (command !== undefined && !parseAiCommand(command))
      return error(actionT("invalidCommand"));
    if (!consoles.get(live.session)?.(target?.database, command))
      return error(actionT("consoleBusy"));
    hub.activeId.set(live.id);
    options.openConsole();
  }

  return {
    quick,
    references,
    isCurrent(session: Session) {
      return hub.live().some((item) => item.id === hub.activeId() && item.session === session);
    },
    register(source: Source) {
      untracked(() => sources.set([...sources(), source]));
      cleanup(() => sources.set(sources().filter((item) => item !== source)));
    },
    registerConsole(session: Session, draft: ConsoleDraft) {
      consoles.set(session, draft);
      cleanup(() => consoles.delete(session));
    },
    onOpenKey,
    onInsertCommand: (command: string, target?: AiTarget) => showConsole(target, command),
    onOpenConsole: (target?: AiTarget) => showConsole(target),
  };
}

export type AiContextActions = ReturnType<typeof createAiContext>;
