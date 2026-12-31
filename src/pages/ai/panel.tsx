import {
  cleanup,
  computed,
  effect,
  keymap,
  linkedSignal,
  signal,
  Scroll,
  Text,
  token,
  View,
} from "nsh";
import { Button } from "nsh/base";
import { Action } from "../../components/action";
import { Field, Hint } from "../../components/form-controls";
import { Icon } from "../../components/icon";
import { IconButton } from "../../components/icon-button";
import { useToast } from "../../components/toast";
import { aiClient } from "../../data/ai/client";
import type { AiMessage, AiTarget } from "../../data/ai/contract";
import type { AiContextActions } from "../../data/ai/context";
import type { AiState } from "../../data/ai/state";
import type { AiShortcuts } from "../../data/preferences";
import { dropAttachments } from "./attachments";
import { Composer, type Picker } from "./composer";
import { History } from "./history";
import { AiMessages } from "./messages";
import { p } from "./panel-text";
import { commands, type Command } from "./panel-values";
import { Parameters, TargetPicker } from "./session-controls";

type Page =
  | "chat"
  | "history"
  | "options"
  | "parameters"
  | "queue"
  | "clear"
  | "compact";

type PanelProps = {
  ai: AiState;
  context: AiContextActions;
  visible: boolean;
  shortcuts: AiShortcuts;
  onClose: () => void;
  onSettings: () => void;
  onChatSettings: () => void;
  onUnlock: () => void;
  onOpenKey: (target: AiTarget, key: string) => void;
  onInsertCommand: (command: string, target?: AiTarget) => void;
  onOpenConsole: (target?: AiTarget) => void;
};

export function AiPanel(props: PanelProps) {
  const ai = props.ai;
  const toast = useToast();
  // Navigation and focus belong to one opening of the dock.
  const page = linkedSignal<Page>(() => {
    void props.visible;
    return "chat";
  });
  const focused = linkedSignal(() => {
    void props.visible;
    return false;
  });
  const focusRequest = signal(0);
  const sessionId = computed(() => ai.current()?.id);
  // Keep an edit separate from the session's saved text and attachments.
  const editing = linkedSignal<AiMessage | undefined>(() => {
    sessionId();
    return undefined;
  });
  const configured = computed(() =>
    ai
      .providers()
      .some(
        (provider) =>
          provider.enabled && provider.models.some((model) => model.enabled),
      ),
  );
  const chat = () => page() === "chat";
  const composerVisible = computed(
    () => props.visible && chat() && configured() && !!ai.current(),
  );
  const composing = linkedSignal(() => {
    composerVisible();
    return false;
  });
  const picker = linkedSignal<Picker>(() => {
    page();
    sessionId();
    void props.visible;
    return undefined;
  });
  function beginEdit(message: AiMessage) {
    picker.set(undefined);
    if (editing()?.id !== message.id) editing.set(message);
    focusRequest.set(focusRequest() + 1);
  }
  const title = () =>
    chat() ? ai.current()?.title || p("untitled") : p(page());
  const busy = () => !!ai.run();
  function back() {
    picker.set(undefined);
    page.set("chat");
  }
  function toggleModels() {
    if (!configured()) return settings();
    if (!ai.current()) ai.ensure();
    page.set("chat");
    picker.set(picker() === "model" ? undefined : "model");
  }
  function show(name: Page) {
    page.set(page() === name ? "chat" : name);
  }
  function create(temporary = false) {
    ai.create(temporary);
    back();
  }
  function settings() {
    back();
    props.onSettings();
  }
  function showInChat(name: "help" | "export") {
    page.set("chat");
    picker.set(name);
  }
  function dismiss() {
    picker.set(undefined);
    focusRequest.set(focusRequest() + 1);
  }
  function command(name: Command) {
    switch (name) {
      case "new":
        return create();
      case "clear":
        return ai.clear();
      case "settings":
        return props.onChatSettings();
      case "compact": {
        const session = ai.current();
        if (!session || session.messages.length <= session.summaryThrough) {
          toast.info(p("nothingToCompact"));
          return;
        }
        return ai.compact();
      }
      case "export":
      case "help":
        return showInChat(name);
      case "model":
        return toggleModels();
      case "ask":
      case "agent":
        return ai.setMode(name);
    }
  }
  effect(() => {
    if (
      !props.visible ||
      (!focused() && !picker()) ||
      composing() ||
      ai.loading()
    )
      return;
    const keys = props.shortcuts;
    const inline = picker() === "help" || picker() === "export";
    return keymap.bind(
      {
        [keys.newChat]: () => create(),
        [keys.history]: () => show("history"),
        [keys.model]: toggleModels,
        [keys.focusInput]: () => {
          if (!configured() || !ai.current()) return;
          back();
          focusRequest.set(focusRequest() + 1);
        },
        [keys.stop]: () => {
          if (picker()) dismiss();
          else if (busy()) ai.stop();
          else if (chat() && editing()) editing.set(undefined);
          else back();
        },
        ...(inline ? { escape: dismiss } : {}),
      },
      { when: "always", forFocus: true },
    );
  });
  return (
    <View
      testID="ai-panel"
      class="flex-1 min-h-0 min-w-0"
      onFocusIn={() => focused.set(true)}
      onFocusOut={() => focused.set(false)}
      onFileDrop={(event) => {
        if (props.visible && chat() && !editing() && !ai.locked() && ai.current())
          void dropAttachments(ai, event);
      }}
    >
      <View class="flex-row h-11 items-center border-b border-border px-2 gap-1">
        <If when={!chat()}>
          <IconButton icon="back" size={28} label={p("back")} onPress={back} />
        </If>
        <Button
          accessibilityLabel={title()}
          class="flex-1 min-w-0 flex-row items-center rounded hover:bg-accent focus:ring-1 focus:ring-ring p-1 gap-1"
          onPress={() => show("history")}
          disabled={ai.loading()}
        >
          <Text
            style={{ numberOfLines: 1 }}
            class="min-w-0 shrink text-(--text-size-13) font-semibold text-foreground"
          >
            {title()}
          </Text>
          {chat() && <Icon name="down" size={12} />}
        </Button>
        <IconButton
          testID="ai-new"
          icon="plus"
          size={28}
          label={p("new")}
          disabled={ai.loading()}
          onPress={() => create()}
        />
        <IconButton
          testID="ai-history"
          icon="timer"
          size={28}
          label={p("history")}
          selected={page() === "history"}
          disabled={ai.loading()}
          onPress={() => show("history")}
        />
        <IconButton
          testID="ai-options"
          icon="ellipsis"
          size={28}
          label={p("options")}
          selected={page() === "options"}
          disabled={ai.loading()}
          onPress={() => show("options")}
        />
        <IconButton
          testID="ai-close"
          icon="close"
          size={28}
          label={p("close")}
          onPress={props.onClose}
        />
      </View>
      <If when={!!ai.error()}>
        <View
          role="alert"
          class="flex-row items-center px-3 py-1 bg-destructive/10 gap-1"
        >
          <Text
            style={{ numberOfLines: 3 }}
            class="flex-1 text-(--text-size-12) text-destructive"
          >
            {ai.error()}
          </Text>
          <IconButton
            icon="close"
            label={p("dismiss")}
            size={24}
            onPress={() => ai.clearError()}
          />
        </View>
      </If>
      <If when={ai.loading()}>
        <View class="flex-1 p-5 justify-center">
          <Hint>{p("loading")}</Hint>
        </View>
      </If>
      <If when={!ai.loading()}>
        <If when={ai.vaultLocked()}>
          <View class="flex-row items-center gap-2 bg-inset px-3 py-1">
            <Text class="flex-1 min-w-0 text-(--text-size-12) text-faint">
              {p(ai.locked() ? "locked" : "vaultLocked")}
            </Text>
            <Action
              testID="ai-unlock"
              compact
              icon="shield"
              label={p("unlock")}
              onPress={props.onUnlock}
            />
          </View>
        </If>
        <If when={chat()}>
          <If when={!!ai.current()?.temporary || busy()}>
            <View class="px-3 py-1 flex-row items-center gap-1 bg-inset">
              <Text
                style={{ numberOfLines: 2 }}
                class="flex-1 min-w-0 text-(--text-size-11) text-steel"
              >
                {[
                  ai.current()?.temporary ? p("private") : "",
                  busy()
                    ? p(
                        ai.run()?.event
                          ? "waiting"
                          : ai.run()?.purpose === "summary"
                            ? "summarizing"
                            : ai.run()?.purpose === "title"
                              ? "titling"
                              : "running",
                      )
                    : "",
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </Text>
            </View>
          </If>
          <If when={!configured()}>
            <View class="m-3 rounded-lg border border-primary/30 bg-primary/5 p-4 gap-3">
              <Icon name="zap" size={22} color={token("primary")} />
              <Text class="text-(--text-size-16) font-semibold text-foreground">
                {p("setup")}
              </Text>
              <Hint>{p("setupHelp")}</Hint>
              <Action
                testID="ai-settings-link"
                primary
                label={p("configure")}
                icon="settings"
                onPress={settings}
              />
            </View>
          </If>
          <If when={!!ai.current()?.messages.length || busy()}>
            <AiMessages
              ai={ai}
              onEdit={configured() ? beginEdit : undefined}
              onOpenKey={props.onOpenKey}
              onInsertCommand={props.onInsertCommand}
              onOpenConsole={props.onOpenConsole}
            />
          </If>
          <If when={!ai.current()?.messages.length && !busy() && configured()}>
            <Welcome ai={ai} create={() => create()} />
          </If>
          <If when={picker() === "help" || picker() === "export"}>
            <View class="mx-2 rounded-lg border border-border-strong bg-panel p-2 gap-1.5">
              <View class="flex-row items-center gap-2">
                <Text class="flex-1 text-(--text-size-13) font-semibold text-foreground">
                  {p(picker() === "export" ? "export" : "help")}
                </Text>
                <IconButton
                  testID="ai-command-dismiss"
                  icon="close"
                  size={24}
                  label={p("dismiss")}
                  onPress={dismiss}
                />
              </View>
              <If when={picker() === "help"}>
                <CommandHelp ai={ai} shortcuts={props.shortcuts} />
              </If>
              <If when={picker() === "export"}>
                <ExportChat ai={ai} dismiss={dismiss} />
              </If>
            </View>
          </If>
          <If when={configured() && !!ai.current()}>
            <Composer
              ai={ai}
              context={props.context}
              visible={props.visible}
              focusRequest={focusRequest()}
              editing={editing()}
              setEditing={editing.set}
              sendKey={props.shortcuts.send}
              stopKey={props.shortcuts.stop}
              onCompose={composing.set}
              onCommand={command}
              onUsage={() => show("compact")}
              onManageModels={settings}
              picker={picker()}
              setPicker={picker.set}
              onQueue={() => show("queue")}
            />
          </If>
        </If>
        <If when={page() === "history"}>
          <History ai={ai} back={back} />
        </If>
        <If when={page() === "parameters"}>
          <Parameters ai={ai} back={back} />
        </If>
        <If when={page() === "queue"}>
          <Queue ai={ai} back={back} />
        </If>
        <If when={page() === "options"}>
          <Scroll class="flex-1 min-h-0" contentClass="gap-2 p-3">
            <Action
              label={p("temporary")}
              icon="eyeOff"
              onPress={() => create(true)}
            />
            <If when={!!ai.current()}>
              <TargetPicker
                ai={ai}
                options
                open={picker() === "targets"}
                setOpen={(open) => picker.set(open ? "targets" : undefined)}
              />
              <Action
                label={p("parameters")}
                icon="sliders"
                onPress={() => show("parameters")}
              />
              <Action
                label={p("compact")}
                icon="collapse"
                onPress={() => show("compact")}
              />
              <Action
                label={p("branch")}
                icon="copy"
                disabled={
                  !ai.current()?.messages.length ||
                  busy() ||
                  !!ai.queue().length
                }
                onPress={() => {
                  const last = ai.current()?.messages.at(-1);
                  if (last) {
                    ai.branch(last.id);
                    back();
                  }
                }}
              />
              <Action
                label={p("export")}
                icon="download"
                onPress={() => showInChat("export")}
              />
              <Action
                label={p("clear")}
                icon="trash"
                disabled={busy()}
                onPress={() => show("clear")}
              />
            </If>
            <Action
              label={p("help")}
              icon="help"
              onPress={() => showInChat("help")}
            />
            <Action label={p("settings")} icon="settings" onPress={settings} />
          </Scroll>
        </If>
        <If when={page() === "clear" || page() === "compact"}>
          <SessionAction ai={ai} action={page()} back={back} />
        </If>
      </If>
    </View>
  );
}

function Welcome(props: { ai: AiState; create: () => void }) {
  const ai = props.ai;
  const prompts = () =>
    ai.attachments().length
      ? ["explain", "risks", "optimize"]
      : ai.model()?.tools !== "no" &&
          ai.current()?.targets.some((t) => ai.bound(t.id))
        ? ["memory", "latency", "health"]
        : ["structure", "expiry", "index"];
  function suggest(text: string) {
    if (!ai.current()) props.create();
    const existing = ai.current()?.draft;
    ai.setDraft(existing ? existing + "\n" + text : text);
  }
  return (
    <Scroll class="flex-1 min-h-0" contentClass="px-4 py-5 gap-3">
      <Text class="text-(--text-size-16) font-semibold text-foreground">
        {p("welcome")}
      </Text>
      <Hint>{p(ai.current()?.temporary ? "private" : "storage")}</Hint>
      <If when={ai.model()?.tools !== "no" && ai.connections().length > 0}>
        <Hint>{p("targetHelp")}</Hint>
      </If>
      {prompts().map((key) => (
        <Button
          class="flex-row items-center gap-2 p-3 bg-inset rounded-md hover:bg-accent focus:ring-1 focus:ring-ring"
          accessibilityLabel={p(key)}
          onPress={() => suggest(p(key))}
        >
          <Text class="flex-1 text-(--text-size-12)/(--line-height-18) text-foreground">
            {p(key)}
          </Text>
          <Icon name="right" size={12} />
        </Button>
      ))}
      {!ai.current() && (
        <Action label={p("new")} primary onPress={props.create} />
      )}
    </Scroll>
  );
}

function Queue(props: { ai: AiState; back: () => void }) {
  const ai = props.ai;
  const editing = signal<string>(),
    draft = signal("");
  return (
    <Scroll class="flex-1 min-h-0" contentClass="gap-2 p-3">
      <Hint>{p(!ai.queue().length ? "emptyQueue" : "queueHelp")}</Hint>
      {ai.queue().map((item, index) => (
        <View class="bg-inset rounded-md p-2 gap-2">
          <Hint>
            #{index + 1} · {p("files", { count: item.attachments.length })}
          </Hint>
          <If when={editing() === item.id}>
            <Field
              compact
              multiline
              label={p("edit")}
              value={draft()}
              onChange={draft.set}
            />
            <View class="flex-row justify-end gap-1">
              <Action
                label={p("cancel")}
                onPress={() => editing.set(undefined)}
              />
              <Action
                label={p("save")}
                primary
                disabled={!draft().trim()}
                onPress={() => {
                  ai.editQueued(item.id, draft());
                  editing.set(undefined);
                }}
              />
            </View>
          </If>
          <If when={editing() !== item.id}>
            <Text class="text-(--text-size-12) text-foreground">
              {item.text}
            </Text>
            <View class="flex-row justify-end gap-1">
              <IconButton
                icon="pencil"
                label={p("edit")}
                onPress={() => {
                  draft.set(item.text);
                  editing.set(item.id);
                }}
              />
              <IconButton
                icon="trash"
                label={p("delete")}
                onPress={() => ai.removeQueued(item.id)}
              />
              <Action
                icon="send"
                compact
                label={p("sendNow")}
                disabled={ai.locked()}
                onPress={() => {
                  ai.sendNow(item.id);
                  props.back();
                }}
              />
            </View>
          </If>
        </View>
      ))}
    </Scroll>
  );
}

function CommandHelp(props: { ai: AiState; shortcuts: AiShortcuts }) {
  const keys = ["newChat", "history", "model", "focusInput", "stop", "send"] as const;
  return (
    <Scroll testID="ai-command-help" class="max-h-56 shrink min-h-0" contentClass="pr-2 gap-1.5">
      <Hint>{p("helpText")}</Hint>
      <View class="h-px bg-border" />
      {commands.map((name) => (
        <View class="flex-row items-center gap-2">
          <Text class="w-20 font-mono text-(--text-size-12) text-steel">/{name}</Text>
          <Text class="flex-1 text-(--text-size-12) text-foreground">{p(name)}</Text>
        </View>
      ))}
      {props.ai.preferences().templates.map((template) => (
        <Text class="text-(--text-size-12) text-steel">
          /{template.name} · {p("template")}
        </Text>
      ))}
      <View class="h-px bg-border" />
      {keys.map((key) => (
        <View class="flex-row items-center gap-2">
          <Text class="flex-1 text-(--text-size-12) text-muted-foreground">
            {p(key === "newChat" ? "new" : key)}
          </Text>
          <Text class="text-(--text-size-12) text-foreground">
            {keymap.label(props.shortcuts[key])}
          </Text>
        </View>
      ))}
    </Scroll>
  );
}

function ExportChat(props: { ai: AiState; dismiss: () => void }) {
  const ai = props.ai;
  const toast = useToast();
  const saving = signal(false);
  const id = ai.current()?.id;
  let active = true;
  cleanup(() => { active = false; });
  async function save(format: "md" | "json") {
    if (!id || id !== ai.current()?.id || saving()) return;
    saving.set(true);
    try {
      if (await aiClient.saveFile(format, ai.exportSession(format, id))) {
        toast.success(p("saved"));
        if (active) props.dismiss();
      }
    } catch {
      toast.error(p("saveError"));
    } finally {
      saving.set(false);
    }
  }
  return (
    <View testID="ai-command-export" class="gap-2">
      <Hint>{p("exportHelp")}</Hint>
      <View class="flex-row items-center gap-2">
        <Action
          icon="download"
          disabled={saving()}
          label="Markdown"
          onPress={() => void save("md")}
        />
        <Action
          icon="download"
          disabled={saving()}
          label="JSON"
          onPress={() => void save("json")}
        />
      </View>
    </View>
  );
}

function SessionAction(props: { ai: AiState; action: Page; back: () => void }) {
  const ai = props.ai;
  const totals = computed(() => ai.totals());
  const id = ai.current()?.id;
  return (
    <Scroll class="flex-1 min-h-0" contentClass="p-4 gap-3">
      <Text class="text-(--text-size-13) font-semibold text-foreground">
        {ai.current()?.title || p("untitled")}
      </Text>
      <If when={props.action === "compact"}>
        <Text class="text-(--text-size-12) text-steel">
          {p("estimate")} · {ai.context().tokens} / {ai.context().limit || "—"}
        </Text>
        <Hint>
          {p("usage", {
            input: totals().usage?.inputTokens ?? "—",
            output: totals().usage?.outputTokens ?? "—",
            cost: totals().cost?.toFixed(5) ?? "—",
          })}
        </Hint>
        <Hint>{p("compactHelp")}</Hint>
        <View selectable>
          <Text class="text-(--text-size-12) text-foreground">
            {ai.current()?.summary}
          </Text>
        </View>
        <Action
          primary
          label={p("compact")}
          disabled={
            ai.locked() ||
            !ai.model() ||
            !!ai.run() ||
            !!ai.queue().length ||
            (ai.current()?.messages.length ?? 0) <=
              (ai.current()?.summaryThrough ?? 0)
          }
          onPress={() => {
            if (id === ai.current()?.id) ai.compact();
            props.back();
          }}
        />
      </If>
      <If when={props.action === "clear"}>
        <Hint>{p("clearHelp")}</Hint>
        <Action
          testID="ai-clear-confirm"
          primary
          label={p("clear")}
          disabled={!!ai.run() || !id}
          onPress={() => {
            if (id === ai.current()?.id) ai.clear();
            props.back();
          }}
        />
      </If>
      <Action label={p("back")} onPress={props.back} />
    </Scroll>
  );
}
