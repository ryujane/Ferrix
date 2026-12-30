import { computed, signal, Scroll, Text, View } from "nsh";
import { Button, Input } from "nsh/base";
import { Action } from "../../components/action";
import { IconButton } from "../../components/icon-button";
import {
  Choice,
  compactInputClass,
  Field,
  Hint,
} from "../../components/form-controls";
import type { AiState } from "../../data/ai/state";
import { p } from "./panel-text";
import {
  databaseNumber,
  modelGroups,
  numericKeys,
  parseNumbers,
  type Numbers,
} from "./panel-values";

type Controls = { ai: AiState; back: () => void };

export function ModelPicker(props: Controls & { settings: () => void }) {
  const ai = props.ai;
  const search = signal("");
  const choices = computed(() =>
    modelGroups(ai.providers(), ai.sessions(), search()),
  );
  const groups = () => [
    ...(choices().recent.length
      ? [{ name: p("recent"), items: choices().recent }]
      : []),
    ...choices().groups,
  ];
  return (
    <View class="flex-1 min-h-0 p-2 gap-2">
      <Input
        testID="ai-model-search"
        autoFocus
        class={compactInputClass}
        value={search()}
        onChange={({ value }) => search.set(value)}
        placeholder={p("searchModel")}
        accessibilityLabel={p("searchModel")}
      />
      <Scroll class="flex-1 min-h-0" contentClass="gap-2">
        {!groups().length && <Hint>{p("noResults")}</Hint>}
        {groups().map((group) => (
          <View class="gap-1">
            <Text class="px-2 text-(--text-size-11) font-semibold text-faint">
              {group.name}
            </Text>
            {group.items.map(({ providerId, provider, model }) => (
              <Button
                class={`rounded-md px-2 py-2 gap-1 hover:bg-accent focus:ring-1 focus:ring-ring disabled:opacity-50 ${ai.current()?.model === model.id && ai.current()?.providerId === providerId ? "bg-selected" : ""}`}
                disabled={!!ai.run() || !!ai.queue().length}
                accessibilityLabel={`${provider} · ${model.name || model.id}`}
                onPress={() => {
                  ai.setModel(providerId, model.id);
                  props.back();
                }}
              >
                <Text
                  style={{ numberOfLines: 1 }}
                  class="text-(--text-size-13) font-medium text-foreground"
                >
                  {model.name || model.id}
                </Text>
                <Text
                  style={{ numberOfLines: 1 }}
                  class="text-(--text-size-11) text-faint"
                >
                  {provider} · {model.id} · {model.contextWindow}
                </Text>
              </Button>
            ))}
          </View>
        ))}
      </Scroll>
      <Action label={p("settings")} icon="settings" onPress={props.settings} />
    </View>
  );
}

function Connection(props: {
  ai: AiState;
  id: string;
  name: string;
  database: number;
}) {
  const ai = props.ai;
  const db = signal(String(props.database));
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
        class={`w-20 ${compactInputClass}`}
        value={db()}
        onChange={({ value }) => db.set(value)}
        accessibilityLabel={`${props.name} DB`}
        maxLength={10}
      />
      <Action
        compact
        label={p(target() ? "rebind" : "bind")}
        disabled={
          !!ai.run() ||
          !!ai.queue().length ||
          value() === undefined ||
          !!(target() && ai.bound(target()!.id))
        }
        onPress={() => {
          const database = value();
          if (database !== undefined) ai.bind(props.id, database);
        }}
      />
    </View>
  );
}

export function Targets(props: Controls) {
  const ai = props.ai;
  return (
    <Scroll class="flex-1 min-h-0" contentClass="p-3 gap-3">
      <Hint>{p("targetHelp")}</Hint>
      {(ai.current()?.targets ?? []).map((target) => (
        <View class="rounded-md bg-inset p-2 gap-1">
          <View class="flex-row items-center gap-1">
            <Text class="flex-1 min-w-0 text-(--text-size-13) font-medium text-foreground">
              {target.name} · DB{target.database}
            </Text>
            <IconButton
              icon="close"
              label={p("unbind")}
              disabled={!!ai.run() || !!ai.queue().length}
              onPress={() => ai.unbind(target.id)}
            />
          </View>
          <View class="flex-row items-center">
            <Text class="flex-1 text-(--text-size-12) text-steel">
              {p(
                !ai.bound(target.id)
                  ? "offline"
                  : ai.authorized(target.id)
                    ? "authorized"
                    : "bound",
              )}
            </Text>
            <If when={ai.authorized(target.id)}>
              <Action
                compact
                icon="shield"
                label={p("revoke")}
                onPress={() => ai.revoke(target.id)}
              />
            </If>
          </View>
        </View>
      ))}
      <Text class="text-(--text-size-13) font-semibold text-foreground">
        {p("connections")}
      </Text>
      {!ai.connections().length && <Hint>{p("noConnections")}</Hint>}
      {ai.connections().map((c) => (
        <Connection ai={ai} id={c.id} name={c.name} database={c.database} />
      ))}
      <Action label={p("done")} primary onPress={props.back} />
    </Scroll>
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
  const effort = signal(initial.reasoningEffort ?? "");
  const stream = signal(String(initial.stream ?? ""));
  const anthropic =
    ai.providers().find((provider) => provider.id === session?.providerId)
      ?.protocol === "anthropic";
  const numbers = computed(() => parseNumbers(fields(), anthropic));
  const levels = anthropic
    ? ["none", "low", "medium", "high", "max"]
    : ["none", "minimal", "low", "medium", "high", "xhigh", "max"];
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
