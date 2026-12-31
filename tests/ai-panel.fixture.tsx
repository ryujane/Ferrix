import { mount, signal, Text, View } from "nsh";
import { Button, Input } from "nsh/base";
import { setLocale } from "nsh/i18n";
import { ToastProvider } from "../src/components/toast";
import { aiClient } from "../src/data/ai/client";
import { defaultAiPreferences, type AiAttachment, type AiTarget } from "../src/data/ai/contract";
import { exportText } from "../src/data/ai/conversation";
import { newModel, newProvider } from "../src/pages/settings/ai-draft";
import { AiSettingsDialog } from "../src/pages/settings/ai-settings";
import type { AiState } from "../src/data/ai/state";
import type { AiContextActions } from "../src/data/ai/context";
import { AiPanel } from "../src/pages/ai/panel";

// Deliberately no store, Redis or provider calls. The fixture exposes sends
// and session changes independently of the composer's text.
function Fixture() {
  setLocale("en");
  const attachments = signal<AiAttachment[]>([]);
  const targets = signal<AiTarget[]>([]);
  const connections = [
    { id: "cache", name: "Order cache", database: 0 },
    { id: "local", name: "Development", database: 2 },
  ];
  // Keep native paste events real, without reading the synthetic URI.
  aiClient.readAttachment = async (uri) => {
    if (uri.endsWith("/missing.csv")) throw new Error("Cannot read file");
    return {
      id: "csv",
      name: "sample.csv",
      mimeType: "text/plain",
      kind: "text",
      data: "a,b",
      size: 3,
    };
  };
  const draft = signal(""),
    sent = signal(""),
    sends = signal(0),
    clears = signal(0),
    created = signal(0),
    references = signal(0);
  const settings = signal(false);
  const compacted = signal(0);
  const exported = signal("");
  aiClient.saveFile = async (format, content) => {
    exported.set(`${format}/${content.includes("Check TTL")}`);
    return true;
  };
  const ready = signal(false),
    mode = signal("ask"),
    custom = signal(false);
  const vaultLocked = signal(false),
    unlocks = signal(0),
    historyClears = signal(0),
    provider = signal("p"),
    saved = signal(["Alpha", "Beta"]);
  const model = {
    ...newModel("demo"),
    name: "Demo",
    supportedEfforts: ["low", "high"],
  };
  const offline = { ...model, name: "Offline" };
  const providers = [
    {
      ...newProvider("OpenAI", "Provider"),
      id: "p",
      baseUrl: "https://api.deepseek.com/v1",
      models: [model],
    },
    { ...newProvider("Ollama", "Local"), id: "local", models: [offline] },
  ];
  const ai = {
    loading: () => false,
    vaultLocked,
    locked: () => vaultLocked() && provider() === "p",
    error: () => "",
    run: () => undefined,
    queue: () => [],
    providers: () => ready() ? providers : [],
    cachedModels: async () => [],
    model: () => (provider() === "local" ? offline : model),
    setModel: (id: string) => provider.set(id),
    attachments,
    attach: (file: AiAttachment) => {
      attachments.set([...attachments(), file]);
      return true;
    },
    detach: (id: string) =>
      attachments.set(attachments().filter((file) => file.id !== id)),
    context: () => ({ tokens: 1, limit: 100, ratio: 0.01 }),
    preferences: () => ({
      ...defaultAiPreferences,
      templates: [{ id: "example", name: "sample", content: "sample prompt" }],
    }),
    current: () => ({
      id: String(created()),
      providerId: provider(),
      model: "demo",
      targets: targets(),
      summaryThrough: 0,
      messages: sent()
        ? [{ id: "user-1", role: "user", content: sent(), createdAt: 1 }]
        : [],
      mode: mode(),
      draft: draft(),
    }),
    connections: () => connections,
    bound: (id: string) => targets().some((target) => target.id === id),
    authorized: () => false,
    bind(connectionId: string, database: number) {
      const name = connections.find((c) => c.id === connectionId)!.name;
      targets.set([
        ...targets(),
        {
          id: `${connectionId}-${database}`,
          connectionId,
          name,
          database,
          generation: "1",
        },
      ]);
    },
    unbind: (id: string) => targets.set(targets().filter((t) => t.id !== id)),
    setDraft: draft.set,
    totals: () => ({}),
    compact: () => compacted.set(compacted() + 1),
    exportSession: (format: "md" | "json") => exportText(ai.current()!, format),
    clear: () => {
      clears.set(clears() + 1);
      sent.set("");
      draft.set("");
    },
    setMode: mode.set,
    send: () => {
      sends.set(sends() + 1);
      sent.set(draft());
      draft.set("");
    },
    edit: (id: string, text: string) => {
      if (id !== "user-1") throw new Error("Unexpected edit target");
      created.set(created() + 1);
      sent.set(text);
      draft.set("");
    },
    create: () => {
      created.set(created() + 1);
      sent.set("");
      draft.set("");
    },
    sessions: (query = "") =>
      saved()
        .filter((title) => title.includes(query))
        .map((title) => ({
          title,
          id: title,
          model: "demo",
          messages:
            title === "Alpha" ? [{ role: "user", content: "Hello" }] : [],
          draft: title === "Beta" ? "Continue later" : "",
          draftAttachments: [],
          updatedAt: 1,
          pinned: title === "Alpha",
        })),
    remove: (id: string) => saved.set(saved().filter((title) => title !== id)),
    clearHistory: async () => {
      historyClears.set(historyClears() + 1);
      saved.set([]);
      return true;
    },
  } as unknown as AiState;
  const context = {
    references: () => [
      {
        id: "key",
        label: "demo-key",
        add: () => references.set(references() + 1),
      },
    ],
  } as unknown as AiContextActions;
  return (
    <View class="flex-1">
      <Input
        testID="outside"
        class="h-8"
        onChange={({ value }) => custom.set(value === "custom")}
      />
      <Button testID="lock" class="h-6" onPress={() => vaultLocked.set(true)}>
        <Text>Lock</Text>
      </Button>
      <Text>{`unlocks=${unlocks()} history=${historyClears()} saved=${saved().length}`}</Text>
      <Text testID="clears">{`clears=${clears()}`}</Text>
      <Text>{`summaries=${compacted()} export=${exported() || "none"}`}</Text>
      <Text testID="calls">
        {`calls=${[sends(), created(), references(), mode()].join("/")}`}
      </Text>
      <AiPanel
        ai={ai}
        context={context}
        visible
        shortcuts={{
          toggle: "mod+j",
          newChat: "mod+n",
          history: "mod+shift+h",
          model: "mod+shift+m",
          focusInput: custom() ? "mod+shift+l" : "mod+l",
          stop: "escape",
          send: custom() ? "mod+enter" : "enter",
        }}
        onClose={() => {}}
        onSettings={() => ready.set(true)}
        onChatSettings={() => settings.set(true)}
        onUnlock={() => unlocks.set(unlocks() + 1)}
        onOpenKey={() => {}}
        onInsertCommand={() => {}}
        onOpenConsole={() => {}}
      />
      <If when={settings()}>
        <AiSettingsDialog
          ai={ai}
          onClose={() => settings.set(false)}
          onUnlock={() => vaultLocked.set(false)}
        />
      </If>
    </View>
  );
}
mount(() => (
  <ToastProvider>
    <Fixture />
  </ToastProvider>
));
