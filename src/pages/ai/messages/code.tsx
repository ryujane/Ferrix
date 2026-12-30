import { computed, signal, Text, token, View } from "nsh";
import {
  Button,
  TextView,
  type TextViewCodeBlock,
  type TextViewInline,
} from "nsh/base";
import { IconButton } from "../../../components/icon-button";
import type { AiTarget } from "../../../data/ai/contract";
import type { AiState } from "../../../data/ai/state";
import { useClipboardCopy } from "../../../utils/clipboard";
import { m } from "./labels";
import { canRequest, destination, prettyJson } from "./presentation";

export interface MessageActions {
  ai: AiState;
  onOpenKey(target: AiTarget, key: string): void;
  onInsertCommand(command: string, target?: AiTarget): void;
  onOpenConsole(target?: AiTarget): void;
}

type Action = "insert" | "open" | "request";

// Redis command fences have no built-in grammar. Color only the command
// token and comments, retaining the original text for selection and copying.
function redisContent(language: string | undefined, code: string) {
  if (
    !/^(redis|redis-cli|redisql)$/i.test(language ?? "") ||
    code.length > 65536
  )
    return;
  const content: TextViewInline[] = [];
  let start = 0;
  for (const match of code.matchAll(
    /^[ \t]*(?:#[^\n]*|[a-z][a-z0-9_.-]*)/gim,
  )) {
    if (content.length > 2048) return;
    content.push({ type: "text", text: code.slice(start, match.index) });
    content.push({
      type: "textStyle",
      color: match[0].includes("#")
        ? token("muted-foreground")
        : token("steel"),
      content: [{ type: "text", text: match[0] }],
    });
    start = match.index + match[0].length;
  }
  content.push({ type: "text", text: code.slice(start) });
  return content;
}

export function Code(props: {
  block: TextViewCodeBlock;
  actions: MessageActions;
  streaming: boolean;
}) {
  const ai = props.actions.ai,
    copy = useClipboardCopy();
  const wrap = signal(false),
    folded = signal(false),
    formatted = signal<string>(),
    choosing = signal<Action>();
  const source = () => props.block.code;
  const shown = () => formatted() ?? source();
  const targets = () => ai.current()?.targets ?? [];
  const requestable = computed(
    () =>
      !props.streaming &&
      !ai.locked() &&
      canRequest(ai.current()?.mode, !!ai.run(), source()) &&
      targets().some((target) => ai.bound(target.id)),
  );
  function apply(action: Action, target?: AiTarget) {
    choosing.set(undefined);
    if (
      action === "request" &&
      target &&
      (!ai.bound(target.id) ||
        ai.target(target.id)?.generation !== target.generation)
    )
      return;
    if (action === "request") {
      if (target && requestable()) ai.command(target.id, source());
    } else if (action === "insert")
      props.actions.onInsertCommand(shown(), target);
    else props.actions.onOpenConsole(target);
  }
  function choose(action: Action) {
    if (action !== "request" && targets().length < 2)
      apply(action, targets()[0]);
    else choosing.set(choosing() === action ? undefined : action);
  }
  return (
    <View class="min-w-0 gap-1 rounded border border-border bg-muted p-1">
      <View class="flex-row flex-wrap items-center">
        <Text
          class="flex-1 min-w-0 px-1 text-(--text-size-11) text-muted-foreground font-mono"
          style={{ numberOfLines: 1 }}
        >
          {props.block.language || m("code")}
        </Text>
        <IconButton
          size={26}
          icon={folded() ? "expand" : "collapse"}
          label={m(folded() ? "expand" : "fold")}
          onPress={() => folded.set(!folded())}
        />
        <IconButton
          size={26}
          icon="wrap"
          label={m("wrap")}
          selected={wrap()}
          onPress={() => wrap.set(!wrap())}
        />
        <If when={!props.streaming && /^\s*[[{]/.test(source())}>
          <IconButton
            size={26}
            icon="braces"
            label={m("format")}
            selected={!!formatted()}
            onPress={() =>
              formatted.set(formatted() ? undefined : prettyJson(source()))
            }
          />
        </If>
        <IconButton
          size={26}
          icon="copy"
          label={m("copy")}
          testID="ai-code-copy"
          onPress={() => void copy(shown())}
        />
        <IconButton
          size={26}
          icon="pencil"
          label={m("insert")}
          testID="ai-code-insert"
          disabled={props.streaming}
          onPress={() => choose("insert")}
        />
        <IconButton
          size={26}
          icon="terminal"
          label={m("open")}
          testID="ai-code-open"
          onPress={() => choose("open")}
        />
        <IconButton
          size={26}
          icon="shield"
          label={m("request")}
          testID="ai-code-request"
          disabled={!requestable()}
          onPress={() => choose("request")}
        />
      </View>
      <If when={!folded()}>
        <TextView
          selectable
          codeBlockActions={[]}
          codeBlockLanguageLabel={false}
          document={{
            blocks: [
              {
                type: "codeBlock",
                language: formatted() ? "json" : props.block.language,
                code: shown(),
                content: redisContent(props.block.language, shown()),
                wrap: wrap(),
              },
            ],
          }}
          classes={{
            codeBlock: "font-mono text-(--text-size-12) text-foreground",
          }}
        />
      </If>
      <If when={!!choosing()}>
        <Text class="px-1 text-(--text-size-11) text-muted-foreground">
          {m(choosing() ?? "code")}
        </Text>
        <Each of={targets()} key={(target) => target.id}>
          {(target) => (
            <Button
              disabled={
                choosing() === "request" &&
                (!ai.bound(target().id) || !requestable())
              }
              class="p-2 rounded hover:bg-accent disabled:opacity-35"
              onPress={() => {
                const action = choosing();
                if (action) apply(action, target());
              }}
            >
              <Text class="text-(--text-size-12) text-foreground">
                {destination(target())}
              </Text>
            </Button>
          )}
        </Each>
      </If>
    </View>
  );
}
