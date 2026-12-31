import {
  computed,
  Scroll,
  signal,
  Text,
  token,
  View,
  type InputRef,
} from "nsh";
import { Button, Input, Popover } from "nsh/base";
import { Icon } from "../../components/icon";
import { ProviderMark } from "../../components/provider-mark";
import { Tooltip } from "../../components/tooltip";
import type { AiModel } from "../../data/ai/contract";
import type { AiState } from "../../data/ai/state";
import { p } from "./panel-text";
import { modelGroups } from "./panel-values";

function modelType(model: AiModel) {
  if (model.embedding) return p("embeddingModel");
  if (model.imageOutput) return p("imageModel");
  if (model.reasoning === "yes") return p("reasoningModel");
  return p("standardModel");
}

export function ModelPicker(props: {
  ai: AiState;
  open: boolean;
  setOpen: (open: boolean) => void;
  settings: () => void;
  onSelect: () => void;
}) {
  const ai = props.ai;
  const name = () => ai.model()?.name || ai.model()?.id || p("chooseModel");
  const provider = computed(() => {
    const id = ai.current()?.providerId;
    return ai.providers().find((item) => item.id === id);
  });
  const label = () => {
    const current = provider();
    return current && ai.model() ? `${current.name} · ${name()}` : name();
  };
  const input = signal<InputRef>();
  const search = signal("");
  const collapsed = signal(new Set<string>());
  const searchCollapsed = signal(new Set<string>());
  const folds = () => (search().trim() ? searchCollapsed : collapsed);
  const isExpanded = (id: string) => !folds()().has(id);
  const choices = computed(() =>
    props.open
      ? modelGroups(ai.providers(), ai.sessions(), search())
      : undefined,
  );
  const busy = () => !!ai.run() || !!ai.queue().length;
  function toggle(id: string) {
    const state = folds();
    const next = new Set(state());
    if (next.has(id)) next.delete(id);
    else next.add(id);
    state.set(next);
    input()?.focus();
  }
  function filter(value: string) {
    search.set(value);
    if (searchCollapsed().size) searchCollapsed.set(new Set());
  }
  return (
    <Popover
      class="flex-1 min-w-0"
      open={props.open}
      onOpenChange={({ open }) => props.setOpen(open)}
      onOpen={() => input()?.focus()}
      onClose={() => filter("")}
      placement="top"
      align="end"
      offset={6}
      margin={8}
      popupClass="w-[260px] p-2 gap-1.5 rounded-lg border border-border-strong bg-panel shadow-xl"
      trigger={
        <View
          testID="ai-model"
          accessibilityLabel={`${p("model")} · ${label()}`}
          tooltip={props.open ? undefined : <Tooltip label={label()} />}
          class="flex-1 min-w-0 h-7 px-1 flex-row items-center justify-end gap-1 rounded-md hover:bg-accent focus:ring-1 focus:ring-ring"
        >
          <If when={!!provider() && !!ai.model()}>
            <ProviderMark url={provider()!.baseUrl} size={14} />
          </If>
          <Text
            style={{ numberOfLines: 1 }}
            class="shrink min-w-0 text-(--text-size-12) font-medium text-foreground"
          >
            {name()}
          </Text>
          <Icon name="down" size={12} />
        </View>
      }
    >
      <Input
        ref={(ref) => input.set(ref)}
        testID="ai-model-search"
        class="h-8 min-w-0 rounded-md border border-border-strong bg-chrome px-2 text-(--text-size-13) text-foreground focus:border-steel"
        value={search()}
        placeholder={p("searchModel")}
        accessibilityLabel={p("searchModel")}
        autoCapitalize="none"
        autoCorrect={false}
        onChange={({ value }) => filter(value)}
      />
      <View class="h-px bg-border" />
      <Scroll
        testID="ai-model-list"
        class="max-h-72 shrink min-h-0"
        contentClass="gap-1 pr-1.5"
      >
        <If when={!choices()?.groups.length}>
          <Text class="p-2 text-(--text-size-12) text-muted-foreground">
            {p("noResults")}
          </Text>
        </If>
        <Each of={choices()?.groups ?? []} key={(group) => group.id}>
          {(group) => {
            const expanded = () => isExpanded(group().id);
            return (
              <View>
                <Button
                  testID={`ai-model-provider-${group().id}`}
                  accessibilityLabel={group().name}
                  expanded={expanded()}
                  class="h-7 px-1.5 flex-row items-center gap-1.5 rounded-md hover:bg-accent focus:ring-1 focus:ring-ring"
                  onPress={() => toggle(group().id)}
                >
                  <Icon name={expanded() ? "down" : "right"} size={12} />
                  <Text
                    style={{ numberOfLines: 1 }}
                    class="flex-1 min-w-0 text-(--text-size-12) font-medium text-muted-foreground"
                  >
                    {group().name}
                  </Text>
                  <Text class="text-(--text-size-11) text-faint">
                    {group().items.length}
                  </Text>
                </Button>
                <If when={expanded()}>
                  <Each of={group().items} key={(item) => item.model.id}>
                    {(item) => {
                      const model = () => item().model;
                      const selected = () =>
                        ai.current()?.providerId === group().id &&
                        ai.current()?.model === model().id;
                      return (
                        <Button
                          testID={`ai-model-option-${group().id}-${model().id}`}
                          accessibilityLabel={`${group().name} · ${model().name || model().id}`}
                          tooltip={
                            <Tooltip
                              label={`${model().id} · ${p("context")} ${model().contextWindow}`}
                            />
                          }
                          selected={selected()}
                          disabled={busy()}
                          class={`h-8 flex-row items-center px-2 gap-1.5 rounded-md focus:ring-1 focus:ring-ring disabled:opacity-50 ${selected() ? "bg-steel/15" : "hover:bg-accent"}`}
                          onPress={() => {
                            ai.setModel(group().id, model().id);
                            props.setOpen(false);
                            props.onSelect();
                          }}
                        >
                          <ProviderMark url={group().url} size={15} />
                          <Text
                            style={{ numberOfLines: 1 }}
                            class={`flex-1 min-w-0 text-(--text-size-12) font-medium ${selected() ? "text-steel" : "text-foreground"}`}
                          >
                            {model().name || model().id}
                          </Text>
                          <Text
                            class={`text-(--text-size-11) ${selected() ? "text-steel" : "text-faint"}`}
                          >
                            {modelType(model())}
                          </Text>
                          <If when={selected()}>
                            <Icon
                              name="check"
                              size={14}
                              color={token("steel")}
                            />
                          </If>
                          <If
                            when={
                              !selected() && choices()?.recent.includes(item())
                            }
                          >
                            <View tooltip={<Tooltip label={p("recent")} />}>
                              <Icon name="timer" size={12} />
                            </View>
                          </If>
                        </Button>
                      );
                    }}
                  </Each>
                </If>
              </View>
            );
          }}
        </Each>
      </Scroll>
      <View class="h-px bg-border" />
      <Button
        testID="ai-manage-models"
        accessibilityLabel={p("manageModels")}
        class="h-8 flex-row items-center gap-2 px-2 rounded-md hover:bg-accent focus:ring-1 focus:ring-ring"
        onPress={props.settings}
      >
        <Icon name="settings" size={14} />
        <Text class="text-(--text-size-12) font-medium text-muted-foreground">
          {p("manageModels")}
        </Text>
      </Button>
    </Popover>
  );
}
