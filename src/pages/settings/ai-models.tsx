import { signal, Text, View } from "nsh";
import { Action } from "../../components/action";
import { Field, Hint } from "../../components/form-controls";
import type { AiCapability, AiModel } from "../../data/ai/contract";
import {
  Heading,
  items,
  Numeric,
  Option,
  Parameters,
  Toggle,
  tr,
} from "./ai-controls";
import { newModel } from "./ai-draft";

export function Models(props: {
  models: AiModel[];
  discovered: string[];
  active: string;
  select: (id: string) => void;
  update: (models: AiModel[]) => void;
  discover: () => void;
  busy: boolean;
  discoveryBlocked: boolean;
}) {
  const query = signal(""),
    limit = signal(12);
  const active = () => props.models.find((m) => m.id === props.active);
  const has = (id: string) => props.models.some((m) => m.id === id);
  const matches = (name: string) =>
    name.toLowerCase().includes(query().trim().toLowerCase());
  const results = () =>
    props.models
      .filter((m) => matches(m.id) || matches(m.name))
      .map((m) => m.id)
      .concat(props.discovered.filter((id) => !has(id) && matches(id)));
  function choose(id: string) {
    if (!id || props.busy) return;
    if (!has(id)) props.update([...props.models, newModel(id)]);
    props.select(id);
    query.set("");
    limit.set(12);
  }
  function patch(change: Partial<AiModel>) {
    props.update(
      props.models.map((m) =>
        m.id === props.active ? { ...m, ...change } : m,
      ),
    );
  }
  return (
    <View class="gap-3">
      <View class="flex-row gap-2 items-end flex-wrap">
        <Field
          compact
          id="ai-model-id"
          label={tr("find")}
          value={query()}
          placeholder={tr("modelId")}
          onChange={(s) => {
            query.set(s);
            limit.set(12);
          }}
        />
        <Action
          testID="ai-add-model"
          label={tr("add")}
          disabled={props.busy || !query().trim() || has(query().trim())}
          onPress={() => choose(query().trim())}
        />
        <Action
          testID="ai-discover"
          label={tr("discover")}
          disabled={props.busy || props.discoveryBlocked}
          onPress={props.discover}
        />
      </View>
      <Hint>{tr("discoverHint")}</Hint>
      <Each of={results().slice(0, limit())} key={(id) => id}>
        {(id) => (
          <Action
            compact
            testID={`ai-model-${id()}`}
            selected={props.active === id()}
            disabled={props.busy}
            label={(has(id()) ? "" : "+ ") + id()}
            onPress={() => choose(id())}
          />
        )}
      </Each>
      <If when={results().length > limit()}>
        <Action label={tr("more")} onPress={() => limit.set(limit() + 24)} />
      </If>
      <Each
        of={props.models.filter((m) => m.id === props.active)}
        key={(m) => m.id}
      >
        {(model) => (
          <View class="gap-3 border-t border-border pt-3">
            <Heading text={model().id} />
            <View class="flex-row items-center gap-2 justify-between">
              <Toggle
                name="modelEnabled"
                value={model().enabled}
                change={(enabled) => patch({ enabled })}
              />
              <Action
                label={tr("remove")}
                icon="trash"
                disabled={props.busy}
                onPress={() => {
                  const next = props.models.filter(
                    (m) => m.id !== active()?.id,
                  );
                  props.update(next);
                  props.select(next[0]?.id ?? "");
                }}
              />
            </View>
            <Field
              compact
              id="ai-display-name"
              label={tr("display")}
              value={model().name}
              onChange={(name) => patch({ name })}
            />
            <View class="flex-row gap-3">
              <Numeric
                required
                name="contextWindow"
                value={model().contextWindow}
                change={(n) => patch({ contextWindow: n! })}
              />
              <Numeric
                required
                name="maxTokens"
                value={model().maxTokens}
                change={(n) => patch({ maxTokens: n! })}
              />
            </View>
            <View class="flex-row gap-2">
              <Each
                of={["vision", "tools", "reasoning"] as const}
                key={(k) => k}
              >
                {(k) => (
                  <Option
                    name={k()}
                    value={model()[k()]}
                    options={items(["auto", "yes", "no"])}
                    change={(v) => patch({ [k()]: v as AiCapability })}
                  />
                )}
              </Each>
            </View>
            <Text class="text-(--text-size-12) text-muted-foreground">
              {tr("prices")}
            </Text>
            <View class="flex-row gap-2">
              <Numeric
                name="input"
                placeholder={tr("unknown")}
                value={model().inputPrice}
                change={(inputPrice) => patch({ inputPrice })}
              />
              <Numeric
                name="output"
                placeholder={tr("unknown")}
                value={model().outputPrice}
                change={(outputPrice) => patch({ outputPrice })}
              />
              <Numeric
                name="cached"
                placeholder={tr("unknown")}
                value={model().cachedPrice}
                change={(cachedPrice) => patch({ cachedPrice })}
              />
            </View>
            <Heading text={tr("overrides")} />
            <Parameters model value={model()} patch={patch} />
          </View>
        )}
      </Each>
    </View>
  );
}
