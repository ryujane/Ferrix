import { mount, signal } from "nsh";
import { Action } from "../../components/action";
import { ToastProvider } from "../../components/toast";
import { defaultAiPreferences } from "../../data/ai/contract";
import type { SettingsState } from "./ai-controls";
import { newProvider } from "./ai-draft";
import { createCredentialSettings } from "../../data/credential-settings";
import { createPreferences } from "../../data/preferences";
import { createLanguageSettings } from "../../i18n";
import { SettingsPage, type SettingsTarget } from "./settings-page";

function Fixture() {
  const preferences = createPreferences();
  const language = createLanguageSettings();
  const target = signal<SettingsTarget>();
  const unexpected = async (): Promise<never> => {
    throw new Error("Navigation must not change credentials or contact a provider");
  };
  const providers = [{ ...newProvider("OpenAI", "Existing"), id: "existing" }];
  const ai: SettingsState = {
    loading: () => false,
    vaultLocked: () => true,
    error: () => "",
    providers: () => providers,
    preferences: () => defaultAiPreferences,
    stats: () => [],
    usageTrend: () => [],
    saveProvider: unexpected,
    deleteProvider: unexpected,
    savePreferences: unexpected,
    testProvider: unexpected,
    cachedModels: async () => [],
    listModels: unexpected,
    exportData: unexpected,
    importData: unexpected,
    resetStats: unexpected,
  };
  const credentials = createCredentialSettings(undefined, {
    getStatus: async () => JSON.stringify({
      provider: "keepass",
      keepassExists: true,
      keepassUnlocked: false,
      filePath: "test.kdbx",
    }),
    useKeepass: unexpected,
    useNative: unexpected,
    unlock: unexpected,
    lock: unexpected,
    changeMasterPassword: unexpected,
    requireUnlocked: unexpected,
  });

  return (
    <ToastProvider>
      <Action
        testID="open-credentials"
        label="Unlock"
        onPress={() => target.set("credentials")}
      />
      <SettingsPage
        ai={ai}
        preferences={preferences}
        language={language}
        credentials={credentials}
        requestedCategory={target()}
        onCategoryRequestHandled={() => target.set(undefined)}
      />
    </ToastProvider>
  );
}

mount(Fixture);
