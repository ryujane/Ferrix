import {
  cleanup,
  Picker,
  type PickerModule,
  Scroll,
  signal,
  Text,
  View,
} from "nsh";
import { Action } from "../../components/action";
import { ErrorText, Hint, Segments } from "../../components/form-controls";
import { aiClient } from "../../data/ai/client";
import { t } from "../../i18n";
import {
  confirmAction,
  createEditor,
  type Editor,
  type SettingsState,
  Heading,
  items,
  tr,
} from "./ai-controls";
import { Preferences } from "./ai-preferences";
import { Providers } from "./ai-providers";

function Usage(props: { editor: Editor }) {
  const e = props.editor,
    ai = e.ai,
    period = signal("today");
  const rows = () => ai.stats().filter((row) => row.period === period());
  function reset() {
    void e.run(async () => {
      if ((await confirmAction("reset", tr("resetHint"))) && e.active())
        e.saved(await ai.resetStats());
    });
  }
  return (
    <Scroll class="flex-1 min-h-0" contentStyle={{ padding: 16, gap: 12 }}>
      <Segments
        id="ai-period"
        value={period()}
        items={items(["today", "month", "total"])}
        onChange={period.set}
      />
      <Hint>{tr("estimateHint")}</Hint>
      <If when={!rows().length}>
        <Heading text={tr("empty")} />
      </If>
      <Each of={rows()} key={(r) => JSON.stringify([r.providerId, r.model])}>
        {(r) => (
          <View class="gap-2 py-3 border-b border-border">
            <Heading
              text={
                (ai.providers().find((v) => v.id === r().providerId)?.name ??
                  r().providerId) +
                " · " +
                r().model
              }
            />
            <View class="flex-row flex-wrap gap-3">
              <Text class="text-(--text-size-12) text-foreground">
                {tr("requests")} {r().requests}
              </Text>
              <Text class="text-(--text-size-12) text-foreground">
                {tr("estimate")}{" "}
                {r().cost == null ? tr("unknown") : "$" + r().cost!.toFixed(6)}
              </Text>
            </View>
            <View class="flex-row flex-wrap gap-3">
              <Each
                of={
                  [
                    "inputTokens",
                    "outputTokens",
                    "cachedTokens",
                    "cacheWriteTokens",
                    "reasoningTokens",
                  ] as const
                }
                key={(k) => k}
              >
                {(k) => (
                  <Text class="text-(--text-size-12) text-muted-foreground">
                    {tr(k())} {r().usage?.[k()] ?? tr("unknown")}
                  </Text>
                )}
              </Each>
            </View>
          </View>
        )}
      </Each>
      <Action
        testID="ai-reset"
        label={tr("reset")}
        disabled={e.busy() || !ai.stats().length}
        onPress={reset}
      />
    </Scroll>
  );
}

type ConfigPicker = Pick<PickerModule, "pickFiles">;

function Transfer(props: { editor: Editor; picker?: ConfigPicker }) {
  const e = props.editor;
  function exportFile() {
    void e.run(async () => {
      const json = await e.ai.exportData();
      if (e.active() && (await aiClient.saveFile("json", json)))
        e.notice.set(tr("exported"));
    });
  }
  function importFile() {
    void e.run(async () => {
      const [file] = await (props.picker ?? Picker).pickFiles({
        filters: [{ name: "JSON", extensions: ["json"] }],
        maxSize: 5 * 1024 * 1024,
      });
      if (!file || !e.active()) return;
      if (!file.file) {
        e.error.set(tr("fileError"));
        return;
      }
      if (
        !(await confirmAction("import", file.name + "\n" + tr("importHint"))) ||
        !e.active()
      )
        return;
      const json = await file.file.text();
      if (e.active() && e.saved(await e.ai.importData(json)))
        e.notice.set(tr("imported"));
    });
  }
  return (
    <Scroll class="flex-1 min-h-0" contentStyle={{ padding: 16, gap: 12 }}>
      <Heading text={tr("export")} />
      <Hint>{tr("exportHint")}</Hint>
      <Action
        testID="ai-export"
        label={tr("export")}
        disabled={e.busy()}
        onPress={exportFile}
      />
      <Heading text={tr("import")} />
      <Hint>{tr("importHint")}</Hint>
      <Action
        testID="ai-import"
        label={tr("import")}
        disabled={e.busy()}
        onPress={importFile}
      />
    </Scroll>
  );
}

interface AiSettingsProps {
  ai: SettingsState;
  onUnlock: () => void;
  registerLeave?: (leave: Editor["leave"]) => () => void;
  picker?: ConfigPicker;
}

function SettingsContent(props: AiSettingsProps) {
  const editor = createEditor(props.ai),
    tab = signal("providers");
  if (props.registerLeave) cleanup(props.registerLeave(editor.leave));
  return (
    <View class="flex-1 min-h-0">
      <View class="p-3 gap-2 border-b border-border">
        <Segments
          id="ai-section"
          value={tab()}
          items={items(["providers", "preferences", "usage", "transfer"])}
          disabled={editor.busy()}
          onChange={(v) => {
            if (v !== tab()) editor.leave(() => tab.set(v));
          }}
        />
        <If when={props.ai.vaultLocked()}>
          <View class="flex-row items-center gap-2">
            <View class="flex-1">
              <Hint>{tr("locked")}</Hint>
            </View>
            <Action
              testID="ai-settings-unlock"
              label={t("credentials.unlock")}
              disabled={editor.busy()}
              onPress={() => editor.leave(props.onUnlock)}
            />
          </View>
        </If>
        <ErrorText message={editor.error()} />
        <If when={editor.busy() || !!editor.notice() || editor.dirty()}>
          <Text
            testID="ai-status"
            class="text-(--text-size-12) text-muted-foreground"
          >
            {editor.busy() ? tr("busy") : editor.notice() || tr("unsaved")}
          </Text>
        </If>
      </View>
      <If when={tab() === "providers"}>
        <Providers editor={editor} />
      </If>
      <If when={tab() === "preferences"}>
        <Preferences editor={editor} />
      </If>
      <If when={tab() === "usage"}>
        <Usage editor={editor} />
      </If>
      <If when={tab() === "transfer"}>
        <Transfer editor={editor} picker={props.picker} />
      </If>
    </View>
  );
}

export function AiSettings(props: AiSettingsProps) {
  return (
    <View class="flex-1 min-h-0 min-w-0 bg-workspace" testID="ai-settings">
      <If
        when={!props.ai.loading()}
        else={
          <View class="p-4">
            <Hint>{tr("busy")}</Hint>
          </View>
        }
      >
        <SettingsContent
          ai={props.ai}
          onUnlock={props.onUnlock}
          registerLeave={props.registerLeave}
          picker={props.picker}
        />
      </If>
    </View>
  );
}
