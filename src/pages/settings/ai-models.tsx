import { Scroll, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { Action } from "../../components/action";
import { ErrorText, Field, Hint } from "../../components/form-controls";
import { Icon, type IconName } from "../../components/icon";
import { Modal } from "../../components/modal";
import {
  type AiModel,
  type DiscoveredModel,
  effortLevels,
  modelFields,
} from "../../data/ai/contract";
import { confirmAction, Heading, Numeric, Toggle, tr } from "./ai-controls";
import { editModelFields, fillModel, newModel, validModel } from "./ai-draft";

const capabilities = [
  ["vision", "eye"],
  ["imageOutput", "image"],
  ["tools", "wrench"],
  ["reasoning", "brain"],
  ["embedding", "database"],
] as const satisfies readonly [keyof AiModel, IconName][];

const prices = [
  ["inputPrice", "input"],
  ["outputPrice", "output"],
  ["cachedPrice", "cached"],
  ["cacheWritePrice", "cacheWrite"],
] as const;

export function ModelDialog(props: {
  initial?: AiModel;
  anthropic: boolean;
  busy: boolean;
  locked: boolean;
  error: string;
  lookup: (id: string) => DiscoveredModel | undefined;
  exists: (id: string) => boolean;
  close: () => void;
  apply: (model?: AiModel, close?: boolean) => void;
}) {
  const initial = props.initial;
  const draft = signal(initial ?? newModel(""));
  const issue = signal("");
  const levels = effortLevels(props.anthropic);
  function patch(change: Partial<AiModel>) {
    if (props.busy || props.locked) return;
    const next = editModelFields(draft(), change);
    draft.set(next);
    issue.set("");
    if (!initial) return;
    if (!validModel(next, props.anthropic))
      return issue.set(tr("invalidModel"));
    props.apply(next);
  }
  function changeId(id: string) {
    const prev = draft();
    const info = props.lookup(id.trim());
    if (!info && !props.lookup(prev.id.trim())) return patch({ id });
    // Changing IDs must not carry over the previous model's discovered rates.
    const next: AiModel = { ...prev, id };
    const defaults = newModel(id);
    function reset<K extends (typeof modelFields)[number]>(key: K) {
      if (!prev.manualFields?.includes(key)) next[key] = defaults[key];
    }
    for (const key of modelFields) reset(key);
    issue.set("");
    draft.set(info ? fillModel(next, info) : next);
  }
  function setEffort(level: string) {
    const current = draft().supportedEfforts ?? [];
    const next = current.includes(level)
      ? current.filter((v) => v !== level)
      : [...current, level];
    const effort = draft().reasoningEffort;
    patch({
      supportedEfforts: next.length ? next : undefined,
      ...(effort && effort !== "none" && next.length && !next.includes(effort)
        ? { reasoningEffort: undefined }
        : {}),
    });
  }
  function add() {
    const id = draft().id.trim();
    const model = {
      ...draft(),
      id,
      name: id,
    };
    if (props.exists(id)) return issue.set(tr("duplicateModel"));
    if (!validModel(model, props.anthropic))
      return issue.set(tr("invalidModel"));
    props.apply(model, true);
  }
  async function remove() {
    if (initial && (await confirmAction("removeModel", initial.id)))
      props.apply(undefined, true);
  }
  return (
    <Modal
      id="ai-model-dialog"
      title={tr(initial ? "modelOptions" : "addModel")}
      width={530}
      height={initial ? 590 : 620}
      headerHeight={56}
      onClose={() => {
        if (!props.busy) props.close();
      }}
    >
      <Scroll
        class="flex-1 min-h-0"
        testID="ai-model-options"
        contentStyle={{
          paddingLeft: 28,
          paddingRight: 28,
          paddingBottom: 16,
          gap: 14,
        }}
      >
        <If
          when={!!initial}
          else={
            <Field
              compact
              id="ai-model-id"
              label={tr("modelId")}
              value={draft().id}
              onChange={changeId}
              autoFocus
            />
          }
        >
          <View class="flex-row items-center gap-2">
            <Text class="flex-1 min-w-0 font-mono text-(--text-size-13) text-muted-foreground">
              {draft().id}
            </Text>
            <Action
              testID="ai-remove-model"
              compact
              label={tr("removeModel")}
              icon="trash"
              disabled={props.busy || props.locked}
              onPress={remove}
            />
          </View>
        </If>
        <View class="gap-1">
          <View class="flex-row items-center justify-between">
            <Heading text={tr("capabilities")} />
            <Action
              testID="ai-reset-capabilities"
              compact
              icon="refresh"
              label={tr("resetCapabilities")}
              onPress={() =>
                patch({
                  vision: "auto",
                  tools: "auto",
                  reasoning: "auto",
                  imageOutput: undefined,
                  embedding: undefined,
                  supportedEfforts: undefined,
                })
              }
            />
          </View>
          <View class="flex-row flex-wrap">
            <Each of={capabilities} key={([key]) => key}>
              {(item) => {
                const [key, icon] = item();
                const value = () => draft()[key];
                return (
                  <View
                    class={`w-1/2 flex-row items-center gap-1.5 ${key === "imageOutput" || key === "reasoning" ? "pl-2" : "pr-2"}`}
                  >
                    <Icon name={icon} size={15} />
                    <Text class="text-(--text-size-13) font-medium text-foreground">
                      {tr(key)}
                    </Text>
                    <View class="flex-1 min-w-0">
                      <If when={value() === "auto"}>
                        <Hint>{tr("auto")}</Hint>
                      </If>
                    </View>
                    <Toggle
                      name={key}
                      label={tr(key)}
                      value={
                        value() === true ||
                        value() === "yes" ||
                        value() === "auto"
                      }
                      disabled={props.busy}
                      change={(on) => {
                        if (key === "imageOutput" || key === "embedding")
                          patch({ [key]: on });
                        else if (key === "reasoning" && !on)
                          patch({
                            reasoning: "no",
                            reasoningEffort: undefined,
                            thinkingBudget: undefined,
                            supportedEfforts: undefined,
                          });
                        else patch({ [key]: on ? "yes" : "no" });
                      }}
                    />
                  </View>
                );
              }}
            </Each>
          </View>
        </View>
        <If when={draft().reasoning !== "no"}>
          <View class="gap-1.5">
            <View class="flex-row items-center justify-between">
              <Hint>{tr("supportedEfforts")}</Hint>
              <If when={!draft().supportedEfforts?.length}>
                <Hint>{tr("auto")}</Hint>
              </If>
            </View>
            <View class="flex-row flex-wrap gap-1.5">
              <Each of={levels} key={(level) => level}>
                {(level) => (
                  <Button
                    testID={`ai-level-${level()}`}
                    accessibilityLabel={level()}
                    selected={!!draft().supportedEfforts?.includes(level())}
                    onPress={() => setEffort(level())}
                    class={`h-8 items-center justify-center px-2.5 rounded-md border focus:ring-1 focus:ring-ring ${draft().supportedEfforts?.includes(level()) ? "border-primary bg-selected" : "border-border-strong bg-chrome hover:bg-accent"}`}
                  >
                    <Text class="text-(--text-size-12) font-medium text-foreground">
                      {level() === "xhigh"
                        ? "XHigh"
                        : level().charAt(0).toUpperCase() + level().slice(1)}
                    </Text>
                  </Button>
                )}
              </Each>
            </View>
            <Hint>{tr("effortHint")}</Hint>
          </View>
        </If>
        <View class="flex-row gap-3">
          <Numeric
            required
            name="contextWindow"
            value={draft().contextWindow}
            change={(n) => patch({ contextWindow: n! })}
          />
          <Numeric
            required
            name="maxTokens"
            value={draft().maxTokens}
            change={(n) => patch({ maxTokens: n! })}
          />
        </View>
        <View class="gap-2">
          <View class="flex-row items-center justify-between">
            <Hint>{tr("unitPrice")}</Hint>
            <Hint>{tr("prices")}</Hint>
          </View>
          <View class="flex-row gap-2">
            <Each of={prices} key={([key]) => key}>
              {(item) => (
                <Numeric
                  name={item()[1]}
                  placeholder={tr("unknown")}
                  value={draft()[item()[0]]}
                  change={(price) => patch({ [item()[0]]: price })}
                />
              )}
            </Each>
          </View>
        </View>
      </Scroll>
      <View class="gap-2 px-7 py-3">
        <ErrorText message={issue() || props.error} />
        <If when={props.locked}>
          <Hint>{tr("locked")}</Hint>
        </If>
        <If when={!initial}>
          <View class="flex-row justify-end">
            <Action
              testID="ai-add-model"
              label={tr("add")}
              primary
              disabled={props.busy || props.locked || !draft().id.trim()}
              onPress={add}
            />
          </View>
        </If>
      </View>
    </Modal>
  );
}
