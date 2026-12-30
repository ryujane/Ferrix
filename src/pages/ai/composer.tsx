import {
  computed,
  effect,
  keymap,
  List,
  signal,
  Text,
  token,
  View,
  windowSize,
  type InputRef,
  type ListRef,
} from "nsh";
import { Button, Input } from "nsh/base";
import { Action } from "../../components/action";
import { IconButton } from "../../components/icon-button";
import type { AiContextActions } from "../../data/ai/context";
import type { AiState } from "../../data/ai/state";
import {
  addAttachment,
  AiAttachments,
  pasteAttachments,
  pasteMaxSize,
} from "./attachments";
import { p } from "./panel-text";
import { commands, trigger, type Command } from "./panel-values";

type Suggestion = { id: string; label: string; apply: () => void };

export function Composer(props: {
  ai: AiState;
  context: AiContextActions;
  visible: boolean;
  focusRequest: number;
  sendKey: string;
  stopKey: string;
  onCommand: (command: Command) => void;
  onTargets: () => void;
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
  const draft = () => ai.current()?.draft ?? "";
  const mode = () => ai.current()?.mode ?? "ask";
  const targets = () => ai.current()?.targets ?? [];
  const label = () =>
    targets()
      .map((t) => `${t.name} · DB${t.database}`)
      .join(", ") || p("targets");
  const enabled = () => !!ai.model() && !ai.locked();
  const hasContent = () => !!draft().trim() || !!ai.attachments().length;
  const busy = () => !!ai.run() || !!ai.queue().length;
  const sessionId = computed(() => ai.current()?.id);
  effect(() => {
    sessionId();
    // A request also refocuses an already mounted composer after a message edit.
    void props.focusRequest;
    if (props.visible) input()?.focus();
  });

  function change(value: string) {
    ai.setDraft(value);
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
    replace("");
    props.onCommand(name);
  }
  const match = computed(() =>
    dismissed() || composing() ? undefined : trigger(draft(), cursor()),
  );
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
    const item = match();
    if (item) {
      // Only an exact slash command runs on Enter. Tab and a click are
      // explicit completions, including for a partially typed command.
      if (
        item.kind === "command" &&
        commands.some((name) => name === item.query)
      ) {
        command(item.query as Command);
      } else if (
        candidate() &&
        (item.kind === "reference" || candidate().id.startsWith("template-"))
      ) {
        candidate().apply();
      }
      return;
    }
    if (!enabled() || !hasContent()) return;
    ai.send();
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
        tab: () => candidate()?.apply(),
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
        <Button
          testID="ai-targets"
          accessibilityLabel={label()}
          class="flex-1 min-w-0 rounded px-1 py-1 hover:bg-accent focus:ring-1 focus:ring-ring"
          onPress={props.onTargets}
        >
          <Text
            style={{ numberOfLines: 1 }}
            class="text-(--text-size-11) text-steel"
          >
            {label()}
          </Text>
        </Button>
        <Button
          testID="ai-usage"
          accessibilityLabel={p("compact")}
          onPress={() => props.onCommand("compact")}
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
        <AiAttachments ai={ai} />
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
            )
              void pasteAttachments(ai, event);
            else if (event.text) input()?.insertText(event.text);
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
          <Action
            testID="ai-ask"
            compact
            label="Ask"
            disabled={busy()}
            selected={mode() === "ask"}
            onPress={() => ai.setMode("ask")}
          />
          <Action
            testID="ai-agent"
            compact
            label="Agent"
            disabled={busy()}
            selected={mode() === "agent"}
            onPress={() => ai.setMode("agent")}
          />
          <View class="flex-1" />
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
          <Button
            testID="ai-send"
            accessibilityLabel={p(busy() ? "queue" : "send")}
            disabled={composing() || !hasContent() || (!enabled() && !match())}
            class="h-8 px-2 justify-center rounded-md bg-primary hover:bg-primary/85 disabled:opacity-35 focus:ring-1 focus:ring-ring"
            onPress={submit}
          >
            <Text class="text-(--text-size-12) font-medium text-primary-foreground">
              {p(busy() ? "queue" : "send")}
            </Text>
          </Button>
        </View>
      </View>
      <Text
        style={{ numberOfLines: 1 }}
        class="px-1 text-(--text-size-10) text-faint"
      >
        {p(mode() === "ask" ? "askHint" : "agentHint")} ·{" "}
        {keymap.label(props.sendKey)} {p("send")}
      </Text>
    </View>
  );
}
