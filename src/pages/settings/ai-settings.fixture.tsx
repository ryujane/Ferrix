import { mount, type PickerModule, signal, Text, View } from "nsh";
import { Action } from "../../components/action";
import { defaultAiPreferences, type AiProvider } from "../../data/ai/contract";
import type { Editor, SettingsState } from "./ai-controls";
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
  const visible = signal(true);
  const useOnPick = signal(false);
  let leave: Editor["leave"] | undefined;
  const preferences = signal(defaultAiPreferences);
  const result = signal("idle");
  const ai: SettingsState = {
    providers,
    preferences,
    loading: () => false,
    vaultLocked: locked,
    error: () => "",
    stats: () => [
      {
        period: "today",
        providerId: original.id,
        model: "mock",
        requests: 1,
        cost: 0,
      },
    ],
    async saveProvider({ provider, secret }) {
      const key = secret?.apiKey;
      providers.set([
        ...providers().filter((p) => p.id !== provider.id),
        { ...provider, hasApiKey: key == null ? provider.hasApiKey : !!key },
      ]);
      result.set(key == null ? "retained" : key ? "replaced" : "cleared");
      return true;
    },
    async testProvider(input, model) {
      result.set("tested " + model);
      return { message: "", latencyMs: 7 };
    },
    async listModels() {
      result.set("discovered");
      return ["model-a", "model-b"];
    },
    async savePreferences(p) {
      preferences.set(p);
      result.set("templates " + p.templates.length);
      return true;
    },
    async resetStats() {
      result.set("reset");
      return true;
    },
    async deleteProvider() {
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
      <If when={visible()}>
        <AiSettings
          ai={ai}
          picker={useOnPick() ? undefined : fixturePicker}
          registerLeave={(guard) => {
            leave = guard;
            return () => {
              leave = undefined;
            };
          }}
          onUnlock={() => {
            result.set("unlock requested");
            locked.set(false);
          }}
        />
      </If>
      <Action
        testID="fixture-on-pick"
        label="Use test picker"
        onPress={() => useOnPick.set(true)}
      />
      <Action
        testID="fixture-panel-unlock"
        label="Panel unlock"
        onPress={() => {
          if (!leave) result.set("unregistered");
          else
            leave(() => {
              visible.set(false);
              result.set("credentials");
            });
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

mount(Fixture);
