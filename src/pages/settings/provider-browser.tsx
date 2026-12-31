import {
  computed,
  type JSX,
  Scroll,
  type Signal,
  signal,
  Text,
  View,
} from "nsh";
import { Button } from "nsh/base";
import { ProviderMark } from "../../components/provider-mark";
import { Hint } from "../../components/form-controls";
import { IconButton } from "../../components/icon-button";
import type { AiProvider } from "../../data/ai/contract";
import { type Editor, tr } from "./ai-controls";
import { type Preset, presets } from "../../data/ai/provider-presets";
import { BrowserSearch } from "./provider-search";

interface BrowserProps {
  editor: Editor;
  query: Signal<string>;
  selected?: { id: string; key: string };
  select: (id: string) => void;
  openCustom: () => void;
  renderProvider: (entry: () => Entry) => JSX.Element;
}

interface Entry {
  id: string;
  name: string;
  url: string;
  saved?: AiProvider;
  preset?: Preset;
}

export function ProviderBrowser(props: BrowserProps) {
  const e = props.editor;
  const query = props.query;
  const width = signal(800);
  const narrow = () => width() < 640;
  const entries = computed(() => {
    const saved = e.ai.providers();
    const addresses = new Set(saved.map((p) => p.baseUrl.replace(/\/+$/, "")));
    const list: Entry[] = saved.map((p) => ({
      id: p.id,
      name: p.name,
      url: p.baseUrl,
      saved: p,
    }));
    for (const preset of Object.keys(presets) as Preset[]) {
      const url = presets[preset];
      if (!url || addresses.has(url)) continue;
      const name = /^[a-z]/.test(preset) ? tr(preset) : preset;
      list.push({ id: `preset-${preset}`, name, url, preset });
    }
    return list;
  });
  const selected = computed(
    () =>
      entries().find((item) => item.id === props.selected?.id) ??
      entries().find((item) => item.id === props.selected?.key) ??
      entries().find((item) => item.saved?.enabled) ??
      entries()[0],
  );
  const groups = computed(() => {
    const key = query().trim().toLowerCase();
    const matches = entries().filter(
      (item) =>
        !key ||
        item.name.toLowerCase().includes(key) ||
        item.url.toLowerCase().includes(key),
    );
    return [
      {
        title: tr("enabledGroup"),
        rows: matches.filter((item) => item.saved?.enabled),
      },
      {
        title: tr("disabled"),
        rows: matches.filter((item) => item.saved && !item.saved.enabled),
      },
      { title: tr("presets"), rows: matches.filter((item) => item.preset) },
    ].filter((group) => group.rows.length);
  });
  return (
    <View
      onLayout={({ bounds }) => width.set(bounds.size.width)}
      class={`flex-1 min-h-0 min-w-0 bg-background p-4 gap-4 ${narrow() ? "flex-col" : "flex-row"}`}
    >
      <View
        class="gap-3 min-h-0"
        style={
          narrow()
            ? { height: 155 }
            : { width: Math.min(250, Math.round(width() * 0.27)) }
        }
      >
        <View class="flex-row items-center gap-1">
          <BrowserSearch
            id="ai-provider-search"
            placeholder={tr("searchProviders")}
            value={query()}
            change={query.set}
          />
          <IconButton
            testID="ai-add-provider"
            icon="plus"
            label={tr("new")}
            size={30}
            disabled={e.busy()}
            onPress={props.openCustom}
          />
        </View>
        <View class="flex-1 min-h-0 rounded-xl border border-border bg-workspace overflow-hidden">
          <Scroll
            testID="ai-provider-list"
            class="flex-1 min-h-0"
            contentStyle={{ padding: 7, gap: 10 }}
          >
            <If when={!groups().length}>
              <Hint>{tr("noMatches")}</Hint>
            </If>
            <Each of={groups()} key={(group) => group.title}>
              {(group) => (
                <View class="gap-0.5">
                  <Text class="px-2 py-1.5 font-medium text-(--text-size-12) text-muted-foreground">
                    {group().title}
                  </Text>
                  <Each of={group().rows} key={(item) => item.id}>
                    {(item) => (
                      <View
                        class={`flex-row items-center rounded-md px-1 ${item().id === selected().id ? "bg-selected" : "hover:bg-accent"}`}
                      >
                        <Button
                          testID={`ai-select-${item().id}`}
                          accessibilityLabel={item().name}
                          selected={item().id === selected().id}
                          disabled={e.busy()}
                          class="flex-1 min-w-0 flex-row items-center h-9 px-1 gap-2 rounded-md focus:ring-1 focus:ring-ring"
                          onPress={() => {
                            if (item().id !== selected().id)
                              e.leave(() => props.select(item().id));
                          }}
                        >
                          <ProviderMark size={19} url={item().url} />
                          <Text
                            style={{ numberOfLines: 1 }}
                            class={`flex-1 min-w-0 text-(--text-size-13) text-foreground ${item().id === selected().id ? "font-semibold" : ""}`}
                          >
                            {item().name}
                          </Text>
                        </Button>
                      </View>
                    )}
                  </Each>
                </View>
              )}
            </Each>
          </Scroll>
        </View>
      </View>
      <Each
        of={[selected()]}
        key={(item) =>
          item.id === props.selected?.id ? props.selected.key : item.id
        }
      >
        {(item) => props.renderProvider(item)}
      </Each>
    </View>
  );
}
