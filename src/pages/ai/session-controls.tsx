import { computed, signal, Scroll, Text, View, type InputRef } from "nsh";
import { Input, Popover } from "nsh/base";
import { Action } from "../../components/action";
import { Choice, Field, Hint } from "../../components/form-controls";
import { Icon } from "../../components/icon";
import { IconButton } from "../../components/icon-button";
import { Tooltip } from "../../components/tooltip";
import { effortLevels } from "../../data/ai/contract";
import type { AiState } from "../../data/ai/state";
import { p } from "./panel-text";
import {
  databaseNumber,
  numericKeys,
  parseNumbers,
  type Numbers,
} from "./panel-values";

type Controls = { ai: AiState; back: () => void };

function Connection(props: {
  ai: AiState;
  id: string;
  name: string;
  database: number;
}) {
  const ai = props.ai;
  const db = signal(String(props.database));
  const input = signal<InputRef>();
  const value = () => databaseNumber(db());
  const target = () =>
    ai
      .current()
      ?.targets.find(
        (t) => t.connectionId === props.id && t.database === value(),
      );
  return (
    <View class="flex-row items-center gap-1">
      <Text
        style={{ numberOfLines: 1 }}
        class="flex-1 min-w-0 text-(--text-size-12) text-foreground"
      >
        {props.name}
      </Text>
      <Text class="text-(--text-size-11) text-faint">DB</Text>
      <Input
        testID={`ai-target-db-${props.id}`}
        ref={(ref) => input.set(ref)}
        selectTextOnFocus
        class="w-16 h-8 rounded-md border border-border-strong bg-chrome px-2 text-(--text-size-12) text-foreground focus:border-steel"
        value={db()}
        onChange={({ value }) => db.set(value)}
        accessibilityLabel={`${props.name} DB`}
        maxLength={10}
      />
      <Action
        compact
        testID={`ai-target-add-${props.id}`}
        label={p(target() && !ai.bound(target()!.id) ? "rebind" : "bind")}
        disabled={
          !!ai.run() ||
          !!ai.queue().length ||
          value() === undefined ||
          !!(target() && ai.bound(target()!.id))
        }
        onPress={() => {
          const database = value();
          if (database === undefined) return;
          ai.bind(props.id, database);
          input()?.focus();
          input()?.setSelection(0, db().length);
        }}
      />
    </View>
  );
}

export function TargetPicker(props: {
  ai: AiState;
  options?: boolean;
  open: boolean;
  setOpen: (open: boolean) => void;
}) {
  const ai = props.ai;
  const targets = () => ai.current()?.targets ?? [];
  const label = computed(() => {
    if (props.options || !targets().length) return p("targets");
    return targets().map((t) => `${t.name} · DB${t.database}`).join(", ");
  });
  const input = signal<InputRef>();
  const search = signal("");
  const connections = computed(() => props.open ? ai.connections() : []);
  const matches = computed(() => {
    const query = search().trim().toLowerCase();
    return query
      ? connections().filter((c) => c.name.toLowerCase().includes(query))
      : connections();
  });
  return (
    <Popover
      class={props.options ? "h-8" : "flex-1 min-w-0"}
      open={props.open}
      onOpenChange={({ open }) => props.setOpen(open)}
      onOpen={() => input()?.focus()}
      onClose={() => search.set("")}
      placement={props.options ? "bottom" : "top"}
      align="start"
      offset={6}
      margin={8}
      popupClass="w-[288px] p-2 gap-1.5 rounded-lg border border-border-strong bg-panel shadow-xl"
      trigger={
        <View
          testID="ai-targets"
          accessibilityLabel={label()}
          tooltip={props.open ? undefined : <Tooltip label={label()} />}
          class={`min-w-0 flex-row items-center gap-1 rounded-md hover:bg-accent focus:ring-1 focus:ring-ring ${props.options ? "h-8 justify-center" : "flex-1 px-1 py-1"}`}
        >
          <Icon name="database" size={14} />
          <Text
            style={{ numberOfLines: 1 }}
            class={`shrink min-w-0 ${props.options ? "text-(--text-size-12) text-foreground" : "text-(--text-size-11) text-steel"}`}
          >
            {label()}
          </Text>
          <Icon name="down" size={12} />
        </View>
      }
    >
      <Input
        ref={(ref) => input.set(ref)}
        testID="ai-target-search"
        class="h-8 min-w-0 rounded-md border border-border-strong bg-chrome px-2 text-(--text-size-13) text-foreground focus:border-steel"
        value={search()}
        placeholder={p("searchConnections")}
        accessibilityLabel={p("searchConnections")}
        autoCapitalize="none"
        autoCorrect={false}
        onChange={({ value }) => search.set(value)}
      />
      <View class="h-px bg-border" />
      <Scroll class="max-h-72 shrink min-h-0" contentClass="gap-1.5 pr-1.5">
        <Text class="px-1 text-(--text-size-12) font-medium text-muted-foreground">
          {p("connections")}
        </Text>
        <If when={!matches().length}>
          <Hint>{p(connections().length ? "noResults" : "noConnections")}</Hint>
        </If>
        <Each of={matches()} key={(c) => c.id}>
          {(c) => (
            <Connection
              ai={ai}
              id={c().id}
              name={c().name}
              database={c().database}
            />
          )}
        </Each>
        <If when={!!targets().length}>
          <View class="h-px bg-border" />
          <Text class="px-1 text-(--text-size-12) font-medium text-muted-foreground">
            {p("targets")} · {targets().length}
          </Text>
          <Each of={targets()} key={(target) => target.id}>
            {(target) => (
              <View class="flex-row items-center gap-1 bg-steel/10 rounded-md px-2 py-1">
                <View class="flex-1 min-w-0 gap-0.5">
                  <Text class="text-(--text-size-12) font-medium text-foreground">
                    {target().name} · DB{target().database}
                  </Text>
                  <Text class="text-(--text-size-11) text-steel">
                    {p(
                      !ai.bound(target().id)
                        ? "offline"
                        : ai.authorized(target().id)
                          ? "authorized"
                          : "bound",
                    )}
                  </Text>
                </View>
                <If when={ai.authorized(target().id)}>
                  <IconButton
                    icon="shield"
                    label={p("revoke")}
                    onPress={() => ai.revoke(target().id)}
                  />
                </If>
                <IconButton
                  testID={`ai-target-remove-${target().id}`}
                  icon="close"
                  label={p("unbind")}
                  disabled={!!ai.run() || !!ai.queue().length}
                  onPress={() => ai.unbind(target().id)}
                />
              </View>
            )}
          </Each>
        </If>
      </Scroll>
      <View class="h-px bg-border" />
      <View class="flex-row items-center gap-2 px-1">
        <Text class="flex-1 min-w-0 text-(--text-size-11)/(--line-height-16) text-faint">
          {p("targetHelp")}
        </Text>
        <Action compact label={p("done")} onPress={() => props.setOpen(false)} />
      </View>
    </Popover>
  );
}

export function Parameters(props: Controls) {
  const ai = props.ai;
  const session = ai.current();
  const initial = session?.parameters ?? {};
  const instructions = signal(session?.instructions ?? "");
  const fields = signal(
    Object.fromEntries(
      numericKeys.map((key) => [key, String(initial[key] ?? "")]),
    ) as Numbers,
  );
  const stream = signal(String(initial.stream ?? ""));
  const anthropic =
    ai.providers().find((provider) => provider.id === session?.providerId)
      ?.protocol === "anthropic";
  const numbers = computed(() => parseNumbers(fields(), anthropic));
  const levels = ["none", ...effortLevels(anthropic, ai.model())];
  const effort = signal(
    initial.reasoningEffort && levels.includes(initial.reasoningEffort)
      ? initial.reasoningEffort
      : "",
  );
  function apply() {
    if (
      !numbers() ||
      ai.current()?.id !== session?.id ||
      ai.run() ||
      ai.queue().length
    )
      return;
    ai.setParameters({
      ...numbers(),
      ...(effort() ? { reasoningEffort: effort() } : {}),
      ...(stream() ? { stream: stream() === "true" } : {}),
    });
    ai.setInstructions(instructions());
    props.back();
  }
  return (
    <Scroll class="flex-1 min-h-0" contentClass="gap-3 p-3">
      <Hint>{p("overrideHelp")}</Hint>
      <Field
        compact
        multiline
        label={p("instructions")}
        value={instructions()}
        onChange={instructions.set}
      />
      {numericKeys.map((key) => (
        <View>
          <Field
            compact
            label={p(key)}
            placeholder={p("inherit")}
            value={fields()[key]}
            onChange={(value) => fields.set({ ...fields(), [key]: value })}
          />
        </View>
      ))}
      {!numbers() && (
        <Text class="text-(--text-size-12) text-destructive">
          {p("invalidNumbers", { max: anthropic ? 1 : 2 })}
        </Text>
      )}
      <Hint>{p("effort")}</Hint>
      <Choice
        id="ai-session-effort"
        label={p("effort")}
        value={effort()}
        onChange={effort.set}
        items={[
          { value: "", title: p("inherit") },
          ...levels.map((value) => ({ value, title: value })),
        ]}
      />
      <Hint>{p("stream")}</Hint>
      <Choice
        label={p("stream")}
        value={stream()}
        onChange={stream.set}
        items={[
          { value: "", title: p("inherit") },
          { value: "true", title: p("on") },
          { value: "false", title: p("off") },
        ]}
      />
      <View class="flex-row justify-end gap-2">
        <Action label={p("cancel")} onPress={props.back} />
        <Action
          primary
          label={p("save")}
          disabled={!numbers() || !!ai.run() || !!ai.queue().length}
          onPress={apply}
        />
      </View>
    </Scroll>
  );
}
