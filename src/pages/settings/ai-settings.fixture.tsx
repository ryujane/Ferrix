import { mount, type PickerModule, signal, Text, View } from "nsh";
import { Action } from "../../components/action";
import { ToastProvider } from "../../components/toast";
import {
  defaultAiPreferences,
  type AiProvider,
  type AiStats,
  type AiUsagePoint,
  type DiscoveredModel,
} from "../../data/ai/contract";
import type { SettingsState } from "./ai-controls";
import { newModel, newProvider } from "./ai-draft";
import { AiSettings } from "./ai-settings";

const config = '{"version":1,"providers":[]}';
// NSH 0.9 AppKit always opens a real file chooser. Substitute only its result.
const fixturePicker: Pick<PickerModule, "pickFiles"> = {
  async pickFiles() {
    const file = new File([config], "settings.json", {
      type: "application/json",
    });
    return [
      {
        file,
        name: file.name,
        type: file.type,
        size: file.size,
        status: "read",
      },
    ];
  },
};

// Only record presence/absence. No test reaches the network or a real vault.
function Fixture() {
  const original = {
    ...newProvider("OpenAI", "Existing"),
    id: "existing",
    hasApiKey: true,
    models: [newModel("mock")],
  };
  const local = {
    ...newProvider("Ollama", "Local fixture"),
    id: "local",
    models: [newModel("local-model")],
  };
  const providers = signal<AiProvider[]>([original, local]);
  const locked = signal(false);
  let lockOnTest = false;
  const useOnPick = signal(false);
  const preferences = signal(defaultAiPreferences);
  const result = signal("idle");
  const catalogs = new Map<string, DiscoveredModel[]>();
  let offline = false;
  let failSave = false;
  const model = { providerId: original.id, model: "mock", cost: 0 };
  const usage = {
    inputTokens: 320,
    outputTokens: 64,
    cachedTokens: 48,
    cacheWriteTokens: 12,
    reasoningTokens: 0,
  };
  const stats = signal<AiStats[]>([
    { ...model, period: "today", requests: 1 },
    { ...model, period: "last7", requests: 7, cost: 0.07,
      usage: { ...usage, inputTokens: 640, outputTokens: 128, cachedTokens: 108 } },
    { ...model, period: "last30", requests: 7, cost: 0.07,
      usage: { ...usage, inputTokens: 640, outputTokens: 128, cachedTokens: 108 } },
    { ...model, period: "month", requests: 5, usage },
    { providerId: local.id, model: "local-model-with-a-long-version-name", period: "month", requests: 2, usage },
    { ...model, period: "total", requests: 9, usage: { ...usage, inputTokens: 920 } },
  ]);
  const usageTrend = signal<AiUsagePoint[]>([
    { period: "today", bucket: "2026-03-07 09", requests: 1, messages: 1,
      inputTokens: null, outputTokens: null, cacheTokens: null },
    { period: "last30", bucket: "2026-02-06", daysAgo: 29, requests: 3, messages: 2,
      inputTokens: 180, outputTokens: 60, cacheTokens: 20 },
    { period: "last30", bucket: "2026-02-28", daysAgo: 7, requests: 2, messages: 2,
      inputTokens: 80, outputTokens: 12, cacheTokens: 10 },
    { period: "month", bucket: "2026-03-01", daysAgo: 6, requests: 2, messages: 1,
      inputTokens: 100, outputTokens: 20, cacheTokens: 12 },
    { period: "month", bucket: "2026-03-03", daysAgo: 4, requests: 4, messages: 3,
      inputTokens: 420, outputTokens: 90, cacheTokens: 80 },
    { period: "month", bucket: "2026-03-07", daysAgo: 0, requests: 1, messages: 1,
      inputTokens: 120, outputTokens: 18, cacheTokens: 28 },
  ]);
  const ai: SettingsState = {
    providers,
    preferences,
    loading: () => false,
    vaultLocked: locked,
    error: () => "",
    stats,
    usageTrend,
    async cachedModels(id) {
      return catalogs.get(id) ?? [];
    },
    async saveProvider({ provider, secret }, catalog) {
      if (failSave) {
        result.set("write failed");
        return false;
      }
      if (catalog) catalogs.set(provider.id, catalog);
      const key = secret?.apiKey;
      providers.set([
        ...providers().filter((p) => p.id !== provider.id),
        { ...provider, hasApiKey: key == null ? provider.hasApiKey : !!key },
      ]);
      result.set(key == null ? "retained" : key ? "replaced" : "cleared");
      return true;
    },
    async testProvider(input, model) {
      if (offline)
        throw Object.assign(new Error("offline"), { code: "ERR_OFFLINE" });
      if (!input.provider.models.some((item) => item.id === model))
        throw new Error("Test model missing from request");
      if (lockOnTest) locked.set(true);
      result.set("tested " + model);
      return { message: "", latencyMs: model === "mock" ? 132 : 7 };
    },
    async listModels({ provider, secret }): Promise<DiscoveredModel[]> {
      if (offline) throw new Error("offline");
      result.set("discovered");
      const refresh = provider.models.some((model) => model.id === "model-a");
      const models: DiscoveredModel[] = [
        {
          id: "model-a",
          inputPrice: refresh ? 0.4 : 0.2,
          outputPrice: refresh ? 2.4 : 1.2,
          cachedPrice: 0,
          cacheWritePrice: 0.25,
          contextWindow: 128000,
          maxTokens: 16384,
          tools: "yes",
          vision: "no",
          reasoning: "yes",
          supportedEfforts: ["low", "high"],
        },
        {
          id: "model-b",
          contextWindow: 64000,
          maxTokens: 4096,
          imageOutput: true,
          inputPrice: 0.5,
        },
      ];
      if (
        !secret?.apiKey &&
        providers().some(
          (p) => p.id === provider.id && p.baseUrl === provider.baseUrl,
        )
      )
        catalogs.set(provider.id, models);
      return models;
    },
    async savePreferences(p) {
      preferences.set(p);
      result.set("templates " + p.templates.length);
      return true;
    },
    async resetStats() {
      stats.set([]);
      usageTrend.set([]);
      result.set("reset");
      return true;
    },
    async deleteProvider(id) {
      providers.set(providers().filter((p) => p.id !== id));
      result.set("deleted");
      return true;
    },
    async exportData() {
      throw new Error("No file writes in tests");
    },
    async importData(json) {
      result.set(json === config ? "imported" : "wrong file");
      return true;
    },
  };
  return (
    <View class="flex-1">
      <AiSettings
        ai={ai}
        picker={useOnPick() ? undefined : fixturePicker}
        onUnlock={() => {
          result.set("unlock requested");
          locked.set(false);
        }}
      />
      <Action
        testID="fixture-fail-save"
        label="Fail writes"
        onPress={() => {
          failSave = true;
        }}
      />
      <Action
        testID="fixture-offline"
        label="Offline"
        onPress={() => {
          offline = true;
        }}
      />
      <Action
        testID="fixture-on-pick"
        label="Use test picker"
        onPress={() => useOnPick.set(true)}
      />
      <Action
        testID="fixture-lock-on-test"
        label="Lock on connection test"
        onPress={() => {
          lockOnTest = true;
        }}
      />
      <Action
        testID="fixture-lock"
        label="Lock"
        onPress={() => locked.set(true)}
      />
      <Text>{result()}</Text>
    </View>
  );
}

mount(() => (
  <ToastProvider>
    <Fixture />
  </ToastProvider>
));
