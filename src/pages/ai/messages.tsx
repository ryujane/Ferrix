import { List, signal, Text, View } from "nsh";
import { Button, Input, TextView } from "nsh/base";
import { Action } from "../../components/action";
import { IconButton } from "../../components/icon-button";
import type { AiMessage } from "../../data/ai/contract";
import type { AiRun } from "../../data/ai/state";
import { useClipboardCopy } from "../../utils/clipboard";
import { AttachmentList } from "./attachments";
import { Code, type MessageActions } from "./messages/code";
import { m } from "./messages/labels";
import { duration } from "./messages/presentation";
import { Decision, Tools } from "./messages/tools";

function metadata(msg: AiMessage) {
  const usage = msg.usage,
    parts = [msg.providerName ?? msg.providerId, msg.modelName ?? msg.model];
  if (msg.role === "assistant" && msg.status !== "streaming") {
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
  return parts.filter(Boolean).join(" · ");
}

function Message(props: { message: AiMessage; actions: MessageActions }) {
  const ai = props.actions.ai,
    copy = useClipboardCopy();
  const msg = () => props.message;
  const reasoning = signal(false),
    edit = signal<string>();
  const user = () => msg().role === "user";
  const streaming = () => msg().status === "streaming";
  const busy = () => !!ai.run() || ai.locked();
  return (
    <View
      testID={user() ? "ai-user-message" : "ai-assistant-message"}
      class={`min-w-0 gap-2 ${user() ? "ml-4 p-3 rounded-lg bg-muted" : ""}`}
    >
      <If when={!!msg().reasoning}>
        <Button
          class="rounded hover:bg-accent py-1"
          onPress={() => reasoning.set(!reasoning())}
        >
          <Text class="text-(--text-size-12) text-muted-foreground">
            {reasoning() ? "▾ " : "▸ "}
            {m("reasoning")}
          </Text>
        </Button>
        <If when={reasoning()}>
          <View selectable class="pl-2 border-l border-border">
            <Text class="text-(--text-size-12)/(--line-height-16) text-muted-foreground">
              {msg().reasoning}
            </Text>
          </View>
        </If>
      </If>
      <If when={!!msg().tools?.length}>
        <Tools actions={props.actions} tools={msg().tools ?? []} />
      </If>
      <If when={user() && edit() === undefined}>
        <View selectable>
          <Text class="text-(--text-size-14)/(--line-height-20) text-foreground">
            {msg().content}
          </Text>
        </View>
      </If>
      <If when={edit() !== undefined}>
        <Input
          testID="ai-message-edit-input"
          accessibilityLabel={m("edit")}
          multiline
          class="h-28 p-2 bg-background rounded text-(--text-size-14) text-foreground"
          value={edit() ?? ""}
          onChange={({ value }) => edit.set(value)}
        />
        <View class="flex-row flex-wrap gap-1">
          <Action
            compact
            label={m("cancel")}
            onPress={() => edit.set(undefined)}
          />
          <Action
            compact
            label={m("resend")}
            disabled={busy() || !edit()?.trim()}
            onPress={() => {
              const value = edit();
              if (value?.trim() && !busy()) {
                edit.set(undefined);
                ai.edit(msg().id, value);
              }
            }}
          />
        </View>
      </If>
      <If when={!user() && !!msg().content}>
        <TextView
          selectable
          markdown={msg().content}
          options={{
            html: false,
            images: false,
            links: false,
            streaming: streaming(),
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
      <If when={!!msg().attachments?.length}>
        <AttachmentList items={msg().attachments ?? []} />
      </If>
      <Each of={msg().context ?? []}>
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
        <If when={user()}>
          <IconButton
            size={26}
            icon="pencil"
            label={m("edit")}
            testID="ai-message-edit"
            disabled={busy()}
            onPress={() => edit.set(msg().content)}
          />
        </If>
        <If when={!user()}>
          <IconButton
            size={26}
            icon="refresh"
            label={m("regenerate")}
            testID="ai-message-regenerate"
            disabled={busy()}
            onPress={() => ai.regenerate(msg().id)}
          />
        </If>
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
  plan?: string;
  event?: AiRun["event"];
};

export function AiMessages(props: MessageActions) {
  function rows(): Row[] {
    const session = props.ai.current(),
      run = props.ai.run();
    const items: Row[] = (session?.messages ?? []).map((message) => ({
      id: session?.id + "/message-" + message.id,
      message,
    }));
    if (run?.plan) items.push({ id: "plan-" + run.startedAt, plan: run.plan });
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
        // Remount per identity so edits and consent cannot follow a recycled cell.
        <Each of={[cell()]} key={(item) => item.id}>
          {(row) => (
            <View class="px-3 py-2 min-w-0">
              <If when={!!row().message}>
                <Message message={row().message!} actions={props} />
              </If>
              <If when={!!row().plan}>
                <Text class="text-(--text-size-12) text-muted-foreground">
                  {row().plan}
                </Text>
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
