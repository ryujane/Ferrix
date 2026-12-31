import { computed, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { Action } from "../../components/action";
import { Hint } from "../../components/form-controls";
import { Icon } from "../../components/icon";
import { IconButton } from "../../components/icon-button";
import { Tooltip } from "../../components/tooltip";
import type {
  AiModel,
  AiProvider,
  DiscoveredModel,
} from "../../data/ai/contract";
import { type Editor, Toggle, tr } from "./ai-controls";
import { fillModel, newModel } from "./ai-draft";
import { BrowserSearch } from "./provider-search";

function formatTokens(count: number) {
  if (count < 1_000) return String(count);
  const thousands = Math.round(count / 100) / 10;
  return thousands < 1_000
    ? `${thousands}k`
    : `${Math.round(count / 100_000) / 10}m`;
}

export type SpeedResult = "testing" | { code: string } | number;

function speedTextClass(value?: SpeedResult) {
  if (value === undefined || value === "testing") return;
  if (typeof value === "object" || value >= 1500) return "text-destructive";
  return value < 500 ? "text-success" : "text-chart-3";
}

export function ProviderModels(props: {
  editor: Editor;
  provider: AiProvider;
  discovered: ReadonlyMap<string, DiscoveredModel>;
  fetch: () => void;
  test: (model: AiModel) => void;
  speed: (id: string) => SpeedResult | undefined;
  speedTip?: string;
  onSpeedTip: (id: string, open: boolean) => void;
  fetchLocked: boolean;
  locked: boolean;
  edit: (modelId?: string) => void;
  update: (models: AiModel[]) => void;
}) {
  const e = props.editor;
  const query = signal("");
  const limit = signal(12);
  const models = computed(
    () => new Map(props.provider.models.map((m) => [m.id, m])),
  );
  const all = computed(() => {
    const ids = [...models().keys()];
    for (const id of props.discovered.keys())
      if (!models().has(id)) ids.push(id);
    return ids;
  });
  const matches = computed(() => {
    const term = query().trim().toLowerCase();
    if (!term) return all();
    return all().filter(
      (id) =>
        id.toLowerCase().includes(term) ||
        models().get(id)?.name.toLowerCase().includes(term),
    );
  });
  const count = computed(
    () => props.provider.models.filter((m) => m.enabled).length,
  );
  const pending = () => e.busy() || props.locked;

  // Resolve the whole filtered set, including results beyond the visible page.
  function change(ids: string[], enabled?: boolean) {
    const next = new Map(models());
    let changed = false;
    for (const id of ids) {
      const model = next.get(id);
      const value = enabled ?? !model?.enabled;
      if (value === !!model?.enabled) continue;
      next.set(
        id,
        model
          ? { ...model, enabled: value }
          : fillModel(newModel(id), props.discovered.get(id)!),
      );
      changed = true;
    }
    if (changed) props.update([...next.values()]);
  }
  function isDefault(id: string) {
    const prefs = e.ai.preferences();
    return prefs.providerId === props.provider.id && prefs.model === id;
  }
  function toggleDefault(id: string) {
    const clear = isDefault(id);
    void e.run(async () => {
      e.saved(
        await e.ai.savePreferences({
          ...e.ai.preferences(),
          providerId: clear ? "" : props.provider.id,
          model: clear ? "" : id,
        }),
      );
    });
  }
  return (
    <View class="gap-2">
      <View class="flex-row items-center gap-2 pl-3">
        <Text class="font-medium text-(--text-size-13) text-muted-foreground">
          {tr("models")}
        </Text>
        <Text class="flex-1 text-(--text-size-12) text-muted-foreground">
          {tr("enabledGroup")} {count()} / {all().length}
        </Text>
        <IconButton
          icon="plus"
          testID="ai-summary-add-model"
          label={tr("addModel")}
          size={26}
          disabled={e.busy()}
          onPress={() => props.edit()}
        />
        <Action
          compact
          icon="refresh"
          testID="ai-summary-fetch"
          label={tr("fetch")}
          disabled={e.busy() || props.fetchLocked}
          onPress={props.fetch}
        />
      </View>
      <View class="rounded-xl overflow-hidden border border-border bg-workspace">
        <View class="flex-row items-center px-3 py-2.5 gap-1">
          <BrowserSearch
            id="ai-catalog-search"
            placeholder={tr("searchModels")}
            value={query()}
            change={(text) => {
              query.set(text);
              limit.set(12);
            }}
          />
          <Action
            compact
            testID="ai-model-all"
            label={tr("all")}
            disabled={pending() || !matches().length}
            onPress={() => change(matches(), true)}
          />
          <Action
            compact
            testID="ai-model-invert"
            label={tr("invert")}
            disabled={pending() || !matches().length}
            onPress={() => change(matches())}
          />
        </View>
        <If when={!matches().length}>
          <View class="px-4 py-4 border-t border-border">
            <Hint>{query().trim() ? tr("noMatches") : tr("emptyModels")}</Hint>
          </View>
        </If>
        <Each of={matches().slice(0, limit())} key={(id) => id}>
          {(id) => {
            const model = () => models().get(id());
            const info = () => model() ?? props.discovered.get(id());
            const speed = () => props.speed(id());
            const result = () => {
              const value = speed();
              if (typeof value === "number") return `${value} ms`;
              return typeof value === "object"
                ? tr("testFailed") + value.code
                : "";
            };
            return (
              <View class="flex-row items-center border-t border-border px-3 py-1.5 gap-1">
                <View class="flex-1 min-w-0 flex-row items-center gap-2">
                  <View class="flex-1 min-w-0 flex-row items-center gap-1.5">
                    <Text
                      style={{ numberOfLines: 1 }}
                      class="shrink min-w-0 font-semibold text-(--text-size-13) text-foreground"
                    >
                      {model()?.name ?? id()}
                    </Text>
                    <If when={!!model() && model()?.name !== id()}>
                      <Text
                        style={{ numberOfLines: 1 }}
                        class="shrink min-w-0 font-mono text-(--text-size-11) text-muted-foreground"
                      >
                        {id()}
                      </Text>
                    </If>
                  </View>
                  <View class="flex-row shrink-0 gap-1.5 items-center">
                    <If when={info()?.vision === "yes"}>
                      <Icon name="eye" size={12} />
                    </If>
                    <If when={info()?.imageOutput}>
                      <Icon name="image" size={12} />
                    </If>
                    <If when={info()?.tools === "yes"}>
                      <Icon name="wrench" size={12} />
                    </If>
                    <If when={info()?.reasoning === "yes"}>
                      <Icon name="brain" size={12} />
                    </If>
                    <If when={info()?.embedding}>
                      <Icon name="database" size={12} />
                    </If>
                    <If when={!!info()?.contextWindow}>
                      <Text class="text-(--text-size-12) text-muted-foreground">
                        {formatTokens(info()!.contextWindow!)}
                      </Text>
                    </If>
                  </View>
                  <If when={!model()}>
                    <Text
                      style={{ numberOfLines: 1 }}
                      class="shrink min-w-0 text-(--text-size-11) text-muted-foreground"
                    >
                      {tr("notAdded")}
                    </Text>
                  </If>
                </View>
                <Button
                  testID={`ai-test-${id()}`}
                  accessibilityLabel={`${result() || tr("test")} · ${id()}`}
                  tooltip={
                    <Tooltip
                      label={result() || tr("test")}
                      textClass={speedTextClass(speed())}
                      open={props.speedTip === id() && speed() !== "testing"}
                      onOpenChange={({ open }) => props.onSpeedTip(id(), open)}
                    />
                  }
                  class="w-7 h-7 shrink-0 items-center justify-center rounded hover:bg-accent active:opacity-60 focus:ring-1 focus:ring-ring disabled:opacity-35"
                  disabled={e.busy() || props.fetchLocked}
                  onPress={() =>
                    props.test(model() ?? fillModel(newModel(id()), info()!))
                  }
                >
                  <Icon
                    name={speed() === "testing" ? "timer" : "zap"}
                    size={16}
                  />
                </Button>
                <If when={!!model()}>
                  <IconButton
                    testID={`ai-adjust-${id()}`}
                    icon="sliders"
                    size={28}
                    label={tr("modelOptions") + " · " + id()}
                    disabled={e.busy()}
                    onPress={() => props.edit(id())}
                  />
                  <IconButton
                    testID={`ai-default-${id()}`}
                    icon={isDefault(id()) ? "starFilled" : "star"}
                    size={28}
                    label={
                      tr(isDefault(id()) ? "clearDefault" : "defaultModel") +
                      " · " +
                      id()
                    }
                    disabled={
                      e.busy() ||
                      e.dirty() ||
                      (!isDefault(id()) &&
                        (!props.provider.enabled || !model()?.enabled))
                    }
                    onPress={() => toggleDefault(id())}
                  />
                </If>
                <Toggle
                  name={`catalog-${id()}`}
                  label={tr("modelEnabled") + " · " + id()}
                  value={!!model()?.enabled}
                  disabled={pending()}
                  change={(enabled) => change([id()], enabled)}
                />
              </View>
            );
          }}
        </Each>
        <If when={matches().length > limit()}>
          <Action label={tr("more")} onPress={() => limit.set(limit() + 24)} />
        </If>
      </View>
    </View>
  );
}
