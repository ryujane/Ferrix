import { computed, linkedSignal, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { Action } from "../../../components/action";
import type { AiEvent, AiTool } from "../../../data/ai/contract";
import type { AiState } from "../../../data/ai/state";
import type { MessageActions } from "./code";
import { m } from "./labels";
import {
  destination,
  duration,
  failed,
  prettyJson,
  verifiedKey,
  visible,
} from "./presentation";

type Prompt = Extract<AiEvent, { requestId: string }>;

function Detail(props: { label: string; value: string }) {
  return (
    <View selectable class="gap-1">
      <Text class="text-(--text-size-11) text-muted-foreground">
        {props.label}
      </Text>
      <Text class="text-(--text-size-12)/(--line-height-16) font-mono text-foreground">
        {visible(prettyJson(props.value) ?? props.value)}
      </Text>
    </View>
  );
}

// Commands, diffs and results here are the native policy's display strings.
// Keep them literal, never parse them as Markdown or reconstruct hidden values.
function ToolDetails(props: { tool: AiTool; review?: boolean }) {
  const tool = () => props.tool;
  return (
    <View class="gap-2">
      <If when={!!tool().command}>
        <Detail label={m("command")} value={tool().command} />
      </If>
      <If when={props.review || !!tool().before}>
        <Detail label={m("before")} value={tool().before || m("unavailable")} />
      </If>
      <If when={props.review || !!tool().after}>
        <Detail label={m("after")} value={tool().after || m("unavailable")} />
      </If>
      <If when={!!tool().result}>
        <Detail label={m("result")} value={tool().result ?? ""} />
      </If>
      <If when={!!tool().truncated}>
        <Text class="text-(--text-size-11) text-destructive">
          {m("truncated")}
        </Text>
      </If>
    </View>
  );
}

function ToolRow(props: {
  actions: MessageActions;
  tool: AiTool;
  listOpen: boolean;
}) {
  const expanded = signal(false);
  const ai = props.actions.ai,
    tool = () => props.tool;
  const target = () => ai.target(tool().targetId);
  const link = () =>
    !!tool().targetId && ai.bound(tool().targetId) && verifiedKey(tool(), target());
  return (
    <If when={props.listOpen}>
      <View class="gap-1 border-t border-border pt-2">
        <Button
          testID={`ai-tool-toggle-${tool().id}`}
          class="flex-row items-center rounded hover:bg-accent"
          onPress={() => expanded.set(!expanded())}
        >
          <Text
            class={`text-(--text-size-12) ${failed(tool()) ? "text-destructive" : "text-muted-foreground"}`}
          >
            {expanded() ? "▾ " : "▸ "}
            {tool().name} · {m(tool().status)}
            {tool().durationMs !== undefined
              ? " · " + duration(tool().durationMs!)
              : ""}
          </Text>
        </Button>
        <If when={expanded()}>
          <If when={!!link()}>
            <Button
              testID="ai-tool-key"
              class="rounded p-1 hover:bg-accent"
              onPress={() => {
                const hit = link();
                if (hit) props.actions.onOpenKey(hit.target, hit.key);
              }}
            >
              <Text class="text-(--text-size-12) text-steel font-mono">
                {target() ? destination(target()!) : ""} ↗{" "}
                {visible(JSON.stringify(tool().key ?? ""))}
              </Text>
            </Button>
          </If>
          <If when={!!tool().targetId}>
            <Text class="text-(--text-size-11) text-muted-foreground">
              {target() ? destination(target()!) : m("unbound")}
            </Text>
          </If>
          <ToolDetails tool={tool()} />
        </If>
      </View>
    </If>
  );
}

export function Tools(props: { actions: MessageActions; tools: AiTool[] }) {
  const finished = computed(() =>
    props.tools.reduce(
      (count, tool) =>
        tool.status === "pending" || tool.status === "running" ? count : count + 1,
      0,
    ),
  );
  // Only a new batch or its completion should override a manual toggle.
  const completedCount = computed(() =>
    finished() === props.tools.length ? finished() : 0,
  );
  const listOpen = linkedSignal(() => completedCount() === 0);
  return (
    <View class="gap-2 rounded border border-border p-2">
      <Button
        testID="ai-tools-toggle"
        class="flex-row items-center gap-1 hover:bg-accent"
        onPress={() => listOpen.set(!listOpen())}
      >
        <Text class="text-(--text-size-12) font-semibold text-foreground">
          {listOpen() ? "▾ " : "▸ "}
          {m("tools")} · {finished()}/{props.tools.length}
        </Text>
      </Button>
      <Each of={props.tools} key={(tool) => tool.id}>
        {(tool) => (
          <ToolRow
            actions={props.actions}
            tool={tool()}
            listOpen={listOpen()}
          />
        )}
      </Each>
    </View>
  );
}

export function Decision(props: { ai: AiState; event: Prompt }) {
  // Capture the request identity once. Parent keys each card by requestId.
  const ai = props.ai,
    event = props.event,
    id = event.requestId,
    session = ai.current()?.id;
  const live = () =>
    ai.current()?.id === session &&
    ai.run()?.event?.requestId === id &&
    !ai.locked();
  const tool = event.type === "approve" ? event.tool : undefined;
  const targetId = event.type === "authorize" ? event.targetId : tool?.targetId;
  const target = targetId && ai.target(targetId);
  const providerId =
    event.type === "history" ? event.providerId : ai.current()?.providerId;
  const provider = ai.providers().find((item) => item.id === providerId);
  const valid = () =>
    live() &&
    !!target &&
    (event.type === "authorize" || ai.current()?.mode === "agent") &&
    ai.bound(target.id) &&
    ai.target(target.id)?.generation === target.generation;
  const canSwitch = () => live() && ai.current()?.mode === "ask";
  const unknown = tool && tool.risk !== "read" && tool.risk !== "write";
  function deny() {
    if (!live()) return;
    if (event.type === "budget") ai.stop(session);
    else if (event.type === "approve") ai.approve(id, false);
    else ai.authorize(id, "deny");
  }
  return (
    <View
      testID="ai-decision"
      class="gap-2 rounded-lg border border-border bg-muted p-3"
    >
      <Text class="text-(--text-size-14) font-semibold text-foreground">
        {m(event.type)}
      </Text>
      <If when={!!providerId}>
        <Text class="text-(--text-size-12) text-muted-foreground">
          {[provider?.name ?? providerId, ai.current()?.model]
            .filter(Boolean)
            .join(" · ")}
        </Text>
      </If>
      <If when={!!targetId}>
        <Detail
          label={m("target")}
          value={
            target
              ? destination(target) +
                "\n" +
                target.connectionId +
                " · " +
                target.generation
              : m("unbound")
          }
        />
      </If>
      <If when={event.type === "agentMode"}>
        <If when={event.type === "agentMode" && !!event.reason}>
          <Detail
            label={m("modeReason")}
            value={event.type === "agentMode" ? event.reason : ""}
          />
        </If>
        <Text class="text-(--text-size-12)/(--line-height-16) text-foreground">
          {m("modeScope")}
        </Text>
      </If>
      <If when={event.type === "authorize"}>
        <Text class="text-(--text-size-12) text-foreground">{m("scope")}</Text>
      </If>
      <If when={event.type === "history"}>
        <Text class="text-(--text-size-12) text-foreground">{m("share")}</Text>
      </If>
      <If when={event.type === "budget"}>
        <Text class="text-(--text-size-12) text-foreground">
          {event.type === "budget" ? event.reason : ""}
        </Text>
      </If>
      <If when={!!tool}>
        <Text class="text-(--text-size-12) text-foreground">
          {m(tool?.risk === "read" ? "onceRead" : "onceWrite")}
        </Text>
        <If when={!!unknown}>
          <Text class="text-(--text-size-12) font-semibold text-destructive">
            {m("risk")}
          </Text>
        </If>
        <ToolDetails tool={tool!} review />
      </If>
      <View class="flex-row flex-wrap items-center gap-1">
        <Action
          compact
          testID="ai-deny"
          label={m(event.type === "budget" ? "stop" : "deny")}
          onPress={deny}
        />
        <If when={event.type === "agentMode"}>
          <Action
            compact
            testID="ai-switch-agent"
            label={m("switchAgent")}
            disabled={!canSwitch()}
            onPress={() => {
              if (canSwitch()) ai.enableAgent(id);
            }}
          />
        </If>
        <If when={event.type === "approve"}>
          <Action
            compact
            testID="ai-approve"
            label={m(unknown ? "acceptRisk" : "allow")}
            disabled={!valid() || !tool?.command}
            onPress={() => {
              if (valid() && tool?.command) ai.approve(id, true);
            }}
          />
        </If>
        <If when={event.type === "history" || event.type === "authorize"}>
          <Action
            compact
            testID="ai-authorize-once"
            label={m("once")}
            disabled={event.type === "history" ? !live() : !valid()}
            onPress={() => {
              if (event.type === "history" ? live() : valid())
                ai.authorize(id, "once");
            }}
          />
        </If>
        <If when={event.type === "authorize"}>
          <Action
            compact
            testID="ai-authorize-session"
            label={m("session")}
            disabled={!valid()}
            onPress={() => {
              if (valid()) ai.authorize(id, "session");
            }}
          />
        </If>
        <If when={event.type === "budget"}>
          <Action
            compact
            testID="ai-resume"
            label={m("resume")}
            onPress={() => {
              if (live()) ai.resume(id);
            }}
          />
        </If>
      </View>
    </View>
  );
}
