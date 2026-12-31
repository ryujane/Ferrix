import { computed, List, signal, Text, View } from "nsh";
import { Button, TextView } from "nsh/base";
import { IconButton } from "../../components/icon-button";
import type { AiMessage } from "../../data/ai/contract";
import { messageSections, type MessageSection } from "../../data/ai/conversation";
import type { AiRun } from "../../data/ai/state";
import { useClipboardCopy } from "../../utils/clipboard";
import { AttachmentList } from "./attachments";
import { Code, type MessageActions } from "./messages/code";
import { m } from "./messages/labels";
import { duration } from "./messages/presentation";
import { Decision, Tools } from "./messages/tools";

function metadata(msg: AiMessage) {
  const usage = msg.usage;
  const parts: string[] = [];
  if (msg.status !== "streaming") {
    parts.push(
      usage
        ? "↑ " + usage.inputTokens + " ↓ " + usage.outputTokens + " tokens"
        : m("tokensUnknown"),
    );
    if (usage?.cachedTokens) parts.push(m("cached") + " " + usage.cachedTokens);
    if (usage?.cacheWriteTokens)
      parts.push(m("cacheWrite") + " " + usage.cacheWriteTokens);
    if (usage?.reasoningTokens)
      parts.push(m("reasoningTokens") + " " + usage.reasoningTokens);
    parts.push(
      msg.cost == null
        ? m("costUnknown")
        : "$" + Number(msg.cost.toPrecision(4)),
    );
  }
  if (msg.durationMs != null) parts.push(duration(msg.durationMs));
  return parts.join(" · ");
}

type MessageProps = { message: AiMessage; actions: MessageActions };

type EditAction = { onEdit?: (message: AiMessage) => void };

function UserMessage(props: MessageProps & EditAction) {
  const ai = props.actions.ai;
  const hovered = signal(false);
  return (
    <View
      class="min-w-0 ml-4"
      onMouseEnter={() => hovered.set(true)}
      onMouseLeave={() => hovered.set(false)}
    >
      <View testID="ai-user-message" class="min-w-0 gap-2 p-3 rounded-lg bg-muted">
        <View selectable>
          <Text class="text-(--text-size-14)/(--line-height-20) text-foreground">
            {props.message.content}
          </Text>
        </View>
        <MessageAttachments message={props.message} />
      </View>
      <View class="h-7 items-end justify-end">
        <If when={hovered() && !!props.onEdit}>
          <IconButton
            size={26}
            icon="pencil"
            label={m("edit")}
            testID="ai-message-edit"
            disabled={!!ai.run() || !!ai.queue().length || ai.locked()}
            onPress={() => props.onEdit?.(props.message)}
          />
        </If>
      </View>
    </View>
  );
}

function MessageAttachments(props: { message: AiMessage }) {
  return (
    <>
      <If when={!!props.message.attachments?.length}>
        <AttachmentList items={props.message.attachments ?? []} />
      </If>
      <Each of={props.message.context ?? []}>
        {(context) => (
          <View selectable class="rounded bg-background p-2 gap-1">
            <Text class="text-(--text-size-12) font-semibold text-foreground">
              {context().title}
            </Text>
            <Text class="text-(--text-size-11) text-muted-foreground">
              {context().content}
            </Text>
          </View>
        )}
      </Each>
    </>
  );
}

function ReplySection(props: MessageProps & { section: MessageSection }) {
  const expanded = signal(false);
  const text = computed(() =>
    props.message.content.slice(props.section.start, props.section.end),
  );
  const streaming = () => props.message.status === "streaming";
  return (
    <>
      <If when={props.section.reasoningStart !== undefined}>
        <Button
          testID={`ai-reasoning-${props.section.index}`}
          class="rounded hover:bg-accent py-1"
          onPress={() => expanded.set(!expanded())}
        >
          <Text class="text-(--text-size-12) text-muted-foreground">
            {expanded() ? "▾ " : "▸ "}
            {m("reasoning")}
          </Text>
        </Button>
        <If when={expanded()}>
          <View selectable class="pl-2 border-l border-border">
            <Text class="text-(--text-size-12)/(--line-height-16) text-muted-foreground">
              {props.message.reasoning?.slice(
                props.section.reasoningStart,
                props.section.reasoningEnd,
              )}
            </Text>
          </View>
        </If>
      </If>
      <If when={!!props.section.tools}>
        <Tools actions={props.actions} tools={props.section.tools!} />
      </If>
      <If when={!!text()}>
        <TextView
          selectable
          markdown={text()}
          options={{
            html: false,
            images: false,
            links: false,
            streaming: streaming() && props.section.end === undefined,
          }}
          classes={{
            root: "text-(--text-size-14)/(--line-height-20) text-foreground",
            code: "font-mono text-code-string",
          }}
          renderCodeBlock={(block) => (
            <Code
              actions={props.actions}
              block={block}
              streaming={streaming()}
            />
          )}
        />
      </If>
    </>
  );
}

function AssistantMessage(props: MessageProps) {
  const ai = props.actions.ai,
    copy = useClipboardCopy();
  const msg = () => props.message;
  const tools = computed(() => msg().tools);
  const positions = computed(() => msg().reasoningPositions);
  const legacySummary = computed(() => !positions() && !!msg().reasoning);
  const sections = computed(() => messageSections(
    tools(),
    legacySummary() ? [{ contentOffset: 0, reasoningOffset: 0, toolCount: 0 }] : positions(),
  ));
  const streaming = () => msg().status === "streaming";
  const busy = () => !!ai.run() || ai.locked();
  return (
    <View testID="ai-assistant-message" class="min-w-0 gap-2">
      <Each of={sections()} key={(section) => section.index}>
        {(section) => (
          <ReplySection
            actions={props.actions}
            message={msg()}
            section={section()}
          />
        )}
      </Each>
      <MessageAttachments message={msg()} />
      <If when={!!msg().error || msg().status === "error"}>
        <Text class="text-(--text-size-12) text-destructive">
          {msg().error || m("error")}
        </Text>
      </If>
      <If when={streaming() || msg().status === "cancelled"}>
        <Text class="text-(--text-size-12) text-muted-foreground">
          {m(streaming() ? "running" : "cancelled")}
        </Text>
      </If>
      <If when={!!metadata(msg())}>
        <Text class="text-(--text-size-11)/(--line-height-16) text-muted-foreground">
          {metadata(msg())}
        </Text>
      </If>
      <View class="flex-row items-center">
        <IconButton
          size={26}
          icon="copy"
          label={m("copy")}
          testID="ai-message-copy"
          disabled={!msg().content}
          onPress={() => void copy(msg().content)}
        />
        <IconButton
          size={26}
          icon="refresh"
          label={m("regenerate")}
          testID="ai-message-regenerate"
          disabled={busy()}
          onPress={() => ai.regenerate(msg().id)}
        />
        <IconButton
          size={26}
          icon="network"
          label={m("branch")}
          testID="ai-message-branch"
          disabled={busy()}
          onPress={() => ai.branch(msg().id)}
        />
      </View>
    </View>
  );
}

type Row = {
  id: string;
  message?: AiMessage;
  event?: AiRun["event"];
};

export function AiMessages(props: MessageActions & EditAction) {
  function rows(): Row[] {
    const session = props.ai.current(),
      run = props.ai.run();
    const items: Row[] = (session?.messages ?? []).map((message) => ({
      id: session?.id + "/message-" + message.id,
      message,
    }));
    if (run?.event)
      items.push({
        id: session?.id + "/decision-" + run.event.requestId,
        event: run.event,
      });
    return items;
  }
  return (
    <List
      testID="ai-messages"
      class="flex-1 min-h-0 min-w-0"
      each={rows()}
      keyExtractor={(row) => row.id}
      estimatedItemSize={160}
      alignment="bottom"
      maintainVisibleContentPosition={{ autoscrollToBottomThreshold: 48 }}
    >
      {(cell) => (
        // A virtualized List recycles cells even when their keys change.
        // Remount per identity so hover and consent cannot follow a recycled cell.
        <Each of={[cell()]} key={(item) => item.id}>
          {(row) => (
            <View class="px-3 py-2 min-w-0">
              <If when={row().message?.role === "user"}>
                <UserMessage
                  message={row().message!}
                  actions={props}
                  onEdit={props.onEdit}
                />
              </If>
              <If when={row().message?.role === "assistant"}>
                <AssistantMessage message={row().message!} actions={props} />
              </If>
              <If when={!!row().event}>
                <Decision ai={props.ai} event={row().event!} />
              </If>
            </View>
          )}
        </Each>
      )}
    </List>
  );
}
