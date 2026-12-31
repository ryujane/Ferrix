import {
  cleanup,
  computed,
  Picker,
  type PickerModule,
  Scroll,
  signal,
  View,
} from "nsh";
import { Action } from "../../components/action";
import { Modal } from "../../components/modal";
import { Hint, Segments } from "../../components/form-controls";
import { useToast } from "../../components/toast";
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
import { ModelUsageTable, UsageOverview } from "./ai-usage";

function Usage(props: { editor: Editor }) {
  const e = props.editor,
    ai = e.ai,
    period = signal("today");
  const rows = computed(() =>
    ai.stats().filter((row) => row.period === period()),
  );
  const days = computed(() =>
    period() === "last7" ? 7 : period() === "last30" ? 30 : 0,
  );
  const points = computed(() =>
    ai.usageTrend().filter((p) =>
      days() ? p.daysAgo != null && p.daysAgo < days() : p.period === period(),
    ),
  );
  function reset() {
    void e.run(async () => {
      if ((await confirmAction("reset", tr("resetHint"))) && e.active())
        e.saved(await ai.resetStats());
    });
  }
  return (
    <Scroll
      testID="ai-usage-scroll"
      class="flex-1 min-h-0"
      contentStyle={{ padding: 16, gap: 12 }}
    >
      <Segments
        id="ai-period"
        value={period()}
        items={items(["today", "last7", "last30", "month", "total"])}
        onChange={period.set}
      />
      <If when={rows().length > 0 || points().length > 0} else={<Heading text={tr("empty")} />}>
        <UsageOverview rows={rows()} points={points()} days={days()} />
        <If when={rows().length > 0}>
          <Heading text={tr("modelBreakdown")} />
          <ModelUsageTable rows={rows()} providers={ai.providers()} />
          <Hint>{tr("estimateHint")}</Hint>
        </If>
      </If>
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
  const toast = useToast();
  const tab = signal("providers");
  const editor = createEditor(props.ai, (error, notice) => {
    const options = { id: "ai-settings" };
    if (error) toast.error(error, options);
    else if (notice && tab() !== "providers") toast.success(notice, options);
  });
  if (props.registerLeave) cleanup(props.registerLeave(editor.leave));
  return (
    <View class="flex-1 min-h-0">
      <View class="p-3 flex-row items-center gap-2 border-b border-border">
        <View class="flex-1 min-w-0">
          <Segments
            id="ai-section"
            value={tab()}
            items={items(["providers", "preferences", "usage", "transfer"])}
            disabled={editor.busy()}
            onChange={(v) => {
              if (v !== tab()) editor.leave(() => tab.set(v));
            }}
          />
        </View>
        <If when={props.ai.vaultLocked()}>
          <Action
            testID="ai-settings-unlock"
            label={t("credentials.unlock")}
            icon="key"
            disabled={editor.busy()}
            onPress={() => editor.leave(props.onUnlock)}
          />
        </If>
      </View>
      <If when={tab() === "providers"}>
        <Providers editor={editor} onUnlock={props.onUnlock} />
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

export function AiSettingsDialog(props: {
  ai: SettingsState;
  onClose: () => void;
  onUnlock: () => void;
}) {
  let leave: Editor["leave"] | undefined;
  return (
    <Modal
      id="ai-chat-settings"
      title={t("ai.panel.settings")}
      width={920}
      height={720}
      headerHeight={56}
      onClose={() => (leave ? leave(props.onClose) : props.onClose())}
    >
      <AiSettings
        ai={props.ai}
        registerLeave={(guard) => {
          leave = guard;
          return () => { leave = undefined; };
        }}
        onUnlock={() => {
          props.onClose();
          props.onUnlock();
        }}
      />
    </Modal>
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
