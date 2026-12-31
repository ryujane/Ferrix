import {
  computed,
  effect,
  keymap,
  List,
  Scroll,
  signal,
  Text,
  token,
  View,
  windowSize,
  type InputRef,
  type ListRef,
} from "nsh";
import { Button, Input, Select } from "nsh/base";
import { Action } from "../../components/action";
import { Icon } from "../../components/icon";
import { IconButton } from "../../components/icon-button";
import { Tooltip } from "../../components/tooltip";
import type { AiContextActions } from "../../data/ai/context";
import type { AiMessage } from "../../data/ai/contract";
import type { AiState } from "../../data/ai/state";
import {
  addAttachment,
  AiAttachments,
  AttachmentList,
  pasteAttachments,
  pasteMaxSize,
} from "./attachments";
import { m } from "./messages/labels";
import { ModelPicker } from "./model-picker";
import { p } from "./panel-text";
import { commands, trigger, type Command } from "./panel-values";
import { TargetPicker } from "./session-controls";

export type Picker = "model" | "targets" | "help" | "export" | undefined;

type Suggestion = { id: string; label: string; apply: () => void };

const modes = [
  { value: "ask", title: "Ask" },
  { value: "agent", title: "Agent" },
];

export function Composer(props: {
  ai: AiState;
  context: AiContextActions;
  visible: boolean;
  focusRequest: number;
  editing?: AiMessage;
  setEditing: (message: AiMessage | undefined) => void;
  sendKey: string;
  stopKey: string;
  onCommand: (command: Command) => void;
  onUsage: () => void;
  onManageModels: () => void;
  picker: Picker;
  setPicker: (picker: Picker) => void;
  onQueue: () => void;
  onCompose: (active: boolean) => void;
}) {
  const ai = props.ai;
  const input = signal<InputRef>(),
    list = signal<ListRef>();
  const focused = signal(false),
    composing = signal(false);
  const height = signal(48),
    cursor = signal(0),
    selected = signal(0),
    dismissed = signal(false);
  const draft = () => props.editing?.content ?? ai.current()?.draft ?? "";
  const mode = () => ai.current()?.mode ?? "ask";
  const busy = () => !!ai.run() || !!ai.queue().length;
  const enabled = () =>
    !!ai.model() && !ai.locked() && (!props.editing || !busy());
  const hasContent = () =>
    !!draft().trim() ||
    (props.editing ? !!props.editing.attachments?.length : !!ai.attachments().length);
  const sendLabel = () =>
    props.editing ? m("resend") : p(busy() ? "addToQueue" : "send");
  const sessionId = computed(() => ai.current()?.id);
  effect(() => {
    sessionId();
    // A request also refocuses an already mounted composer after a message edit.
    void props.focusRequest;
    if (props.visible) input()?.focus();
  });

  function change(value: string) {
    if (props.picker === "help" || props.picker === "export")
      props.setPicker(undefined);
    if (props.editing) props.setEditing({ ...props.editing, content: value });
    else ai.setDraft(value);
    cursor.set(value.length);
    selected.set(0);
    dismissed.set(false);
  }
  function replace(text: string, position = text.length) {
    change(text);
    dismissed.set(true);
    input()?.focus();
    const id = sessionId();
    setTimeout(() => {
      if (sessionId() === id && draft() === text)
        input()?.setSelection(position);
    }, 0);
  }
  function command(name: Command) {
    if (name === "clear" && ai.run()) return;
    replace("");
    props.onCommand(name);
  }
  const triggerAtCursor = computed(() =>
    props.editing || composing() ? undefined : trigger(draft(), cursor()),
  );
  const match = () => dismissed() ? undefined : triggerAtCursor();
  const suggestions = computed((): Suggestion[] => {
    const item = match();
    if (!item) return [];
    if (item.kind === "reference") {
      return props.context
        .references()
        .filter((r) => r.label.toLowerCase().includes(item.query))
        .map((r) => ({
          id: r.id,
          label: r.label,
          apply: () => {
            replace(
              draft().slice(0, item.start) + draft().slice(cursor()),
              item.start,
            );
            r.add();
          },
        }));
    }
    return [
      ...commands
        .filter((name) => name.startsWith(item.query))
        .map((name) => ({
          id: name,
          label: `/${name}    ${p(name)}`,
          apply: () => command(name),
        })),
      ...ai
        .preferences()
        .templates.filter((t) => t.name.toLowerCase().includes(item.query))
        .map((t) => ({
          id: "template-" + t.id,
          label: `/${t.name}    ${p("template")}`,
          apply: () => replace(t.content),
        })),
    ];
  });
  const candidate = () => suggestions()[selected()] ?? suggestions()[0];
  function move(step: number) {
    const count = suggestions().length;
    if (!count) return;
    selected.set((selected() + step + count) % count);
    list()?.scrollToIndex({ index: selected(), animated: false });
  }
  function submit() {
    if (composing() || !props.visible) return;
    const item = triggerAtCursor();
    const name = item?.kind === "command"
      ? commands.find((command) => command === item.query)
      : undefined;
    if (name) {
      // After Escape, restore the choices before acting on a built-in command.
      if (dismissed()) {
        dismissed.set(false);
        input()?.focus();
      } else command(name);
      return;
    }
    if (item && !dismissed()) {
      const choice = candidate();
      if (choice && (item.kind === "reference" || choice.id.startsWith("template-")))
        choice.apply();
      return;
    }
    if (!enabled() || !hasContent()) return;
    if (props.editing) ai.edit(props.editing.id, draft());
    else ai.send();
    input()?.focus();
  }
  effect(() => {
    if (
      !props.visible ||
      !focused() ||
      composing() ||
      props.sendKey === "enter"
    )
      return;
    return keymap.bind(props.sendKey, submit, {
      when: "always",
      forFocus: true,
    });
  });
  effect(() => {
    if (!props.visible || !focused() || !match()) return;
    return keymap.bind(
      {
        up: () => move(-1),
        down: () => move(1),
        tab: () => {
          const item = candidate();
          if (!item) return;
          if (match()?.kind === "command" && !item.id.startsWith("template-"))
            change(`/${item.id}`);
          else item.apply();
        },
        escape: () => {
          if (ai.run() && props.stopKey === "escape") ai.stop();
          else dismissed.set(true);
        },
      },
      { when: "always", forFocus: true },
    );
  });
  function replaceReference() {
    const text = draft();
    change(text + (text && !/\s$/.test(text) ? " @" : "@"));
    input()?.focus();
    input()?.setSelection(draft().length);
  }
  return (
    <View class="shrink-0 p-2 gap-1">
      <If when={!!ai.queue().length}>
        <Action
          compact
          icon="timer"
          label={p("queued", { count: ai.queue().length })}
          onPress={props.onQueue}
        />
      </If>
      <View class="flex-row items-center gap-1">
        <TargetPicker
          ai={ai}
          open={props.picker === "targets"}
          setOpen={(open) => props.setPicker(open ? "targets" : undefined)}
        />
        <Button
          testID="ai-usage"
          accessibilityLabel={p("compact")}
          onPress={props.onUsage}
          class="rounded px-1 py-1 hover:bg-accent focus:ring-1 focus:ring-ring"
        >
          <Text
            class={`text-(--text-size-11) ${ai.context().ratio >= 0.8 ? "text-primary" : "text-faint"}`}
          >
            {p("context")}{" "}
            {ai.context().limit
              ? Math.round(ai.context().ratio * 100) + "%"
              : "—"}
          </Text>
        </Button>
      </View>
      <View class="rounded-lg bg-chrome border border-border-strong focus-within:border-steel p-1 gap-1">
        <If when={!!props.editing} else={<AiAttachments ai={ai} />}>
          <If when={!!props.editing?.attachments?.length}>
            <Scroll class="max-h-48" contentClass="gap-1">
              <AttachmentList items={props.editing?.attachments ?? []} />
            </Scroll>
          </If>
        </If>
        <If when={!!match()}>
          <View class="rounded-md bg-panel p-1">
            {!suggestions().length && (
              <Text class="px-2 py-1 text-(--text-size-11) text-faint">
                {p("noMatch")}
              </Text>
            )}
            <List
              ref={(ref) => list.set(ref)}
              each={suggestions()}
              keyExtractor={(s: Suggestion) => s.id}
              estimatedItemSize={28}
              style={{
                height:
                  28 *
                  Math.min(
                    windowSize().height < 600 ? 2 : 4,
                    suggestions().length,
                  ),
              }}
            >
              {(item: () => Suggestion) => (
                <Button
                  class={`h-7 px-2 justify-center rounded ${candidate()?.id === item().id ? "bg-selected" : "hover:bg-accent"}`}
                  accessibilityLabel={item().label}
                  disabled={match()?.kind === "command" && item().id === "clear" && !!ai.run()}
                  onPress={() => item().apply()}
                >
                  <Text
                    style={{ numberOfLines: 1 }}
                    class="text-(--text-size-12) text-foreground"
                  >
                    {item().label}
                  </Text>
                </Button>
              )}
            </List>
          </View>
        </If>
        <Input
          testID="ai-composer"
          ref={(ref) => input.set(ref)}
          multiline
          value={draft()}
          class="min-w-0 px-2 py-1 text-(--text-size-13)/(--line-height-20) text-foreground"
          style={{
            height: Math.max(
              48,
              Math.min(height(), windowSize().height * 0.22),
            ),
          }}
          onContentSizeChange={({ size }) =>
            height.set(Math.ceil(size.height) + 12)
          }
          onChange={({ value }) => change(value)}
          onSelectionChange={({ start }) => {
            cursor.set(start);
            selected.set(0);
          }}
          onFocus={() => focused.set(true)}
          onBlur={() => focused.set(false)}
          onCompositionChange={(e) => {
            composing.set(e.composing);
            props.onCompose(e.composing);
          }}
          pasteBehavior="report"
          onPaste={(event) => {
            // AppKit otherwise inserts file paths even when event.text is empty.
            // A file's alternate text must stay out of the draft on failure too.
            if (
              event.uris.length ||
              event.files.length ||
              event.tooLarge.length
            ) {
              if (!props.editing) void pasteAttachments(ai, event);
            } else if (event.text) input()?.insertText(event.text);
          }}
          pasteMaxSize={pasteMaxSize}
          autoCorrect={false}
          autoCapitalize="none"
          placeholder={p("prompt")}
          accessibilityLabel={p("prompt")}
          submitBehavior={props.sendKey === "enter" ? "submit" : "newline"}
          onSubmit={submit}
        />
        <View class="flex-row items-center gap-1">
          <If
            when={!!props.editing}
            else={
              <>
                <IconButton
                  testID="ai-attach"
                  label={p("attach")}
                  size={28}
                  icon="plus"
                  onPress={() => void addAttachment(ai)}
                />
                <Button
                  class="h-7 w-7 items-center justify-center rounded hover:bg-accent focus:ring-1 focus:ring-ring"
                  accessibilityLabel={p("reference")}
                  onPress={replaceReference}
                >
                  <Text class="text-(--text-size-14) font-medium text-foreground">
                    @
                  </Text>
                </Button>
              </>
            }
          >
            <Action
              compact
              testID="ai-edit-cancel"
              label={m("cancel")}
              onPress={() => {
                props.setEditing(undefined);
                input()?.focus();
              }}
            />
          </If>
          <Select
            testID="ai-mode"
            accessibilityLabel={p("mode")}
            items={modes}
            value={mode()}
            disabled={busy()}
            onChange={({ value }) => {
              if (value === "ask" || value === "agent") ai.setMode(value);
            }}
            placement="top"
            cover={false}
            popupClass="min-w-28 rounded-md border border-border-strong bg-elevated p-1 shadow-xl"
            itemClass="min-h-8 p-2 rounded text-center text-(--text-size-12)/(--line-height-16) text-foreground focus:bg-accent selected:bg-selected"
            trigger={
              <View class="h-7 w-[76px] px-2 flex-row items-center rounded-md border border-border bg-inset hover:bg-accent focus:ring-1 focus:ring-ring disabled:opacity-35">
                <Text class="flex-1 text-(--text-size-12) font-medium text-foreground">
                  {mode() === "agent" ? "Agent" : "Ask"}
                </Text>
                <Icon name="down" size={12} />
              </View>
            }
          />
          <If when={!!ai.run()}>
            <IconButton
              testID="ai-stop"
              size={28}
              color={token("destructive")}
              icon="pause"
              label={p("stop")}
              onPress={() => ai.stop()}
            />
          </If>
          <ModelPicker
            ai={ai}
            open={props.picker === "model"}
            setOpen={(open) => props.setPicker(open ? "model" : undefined)}
            settings={props.onManageModels}
            onSelect={() => input()?.focus()}
          />
          <Button
            testID="ai-send"
            accessibilityLabel={sendLabel()}
            tooltip={<Tooltip label={sendLabel()} />}
            disabled={composing() || !hasContent() || (!enabled() && !match())}
            class="h-8 w-8 shrink-0 items-center justify-center rounded-md bg-primary hover:bg-primary/85 active:opacity-60 disabled:opacity-35 focus:ring-1 focus:ring-ring"
            onPress={submit}
          >
            <Icon name="send" size={16} color={token("primary-foreground")} />
          </Button>
        </View>
      </View>
      <Text
        style={{ numberOfLines: 1 }}
        class="px-1 text-(--text-size-10) text-faint"
      >
        {props.editing ? m("edit") : p(mode() === "ask" ? "askHint" : "agentHint")} ·{" "}
        {keymap.label(props.sendKey)} {props.editing ? m("resend") : p("send")}
      </Text>
    </View>
  );
}
