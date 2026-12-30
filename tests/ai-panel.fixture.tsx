import { mount, signal, Text, View } from "nsh";
import { Button, Input } from "nsh/base";
import { setLocale } from "nsh/i18n";
import { ToastProvider } from "../src/components/toast";
import { aiClient } from "../src/data/ai/client";
import type { AiAttachment } from "../src/data/ai/contract";
import type { AiState } from "../src/data/ai/state";
import type { AiContextActions } from "../src/data/ai/context";
import { AiPanel } from "../src/pages/ai/panel";

// Deliberately no store, Redis or provider calls. The fixture exposes sends
// and session changes independently of the composer's text.
function Fixture() {
  setLocale("en");
  const attachments = signal<AiAttachment[]>([]);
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
    sends = signal(0),
    clears = signal(0),
    created = signal(0),
    references = signal(0);
  const ready = signal(false),
    mode = signal("ask"),
    custom = signal(false);
  const vaultLocked = signal(false),
    unlocks = signal(0),
    historyClears = signal(0),
    provider = signal("p"),
    saved = signal(["Alpha", "Beta"]);
  const model = { name: "Demo", id: "demo", enabled: true };
  const ai = {
    loading: () => false,
    vaultLocked,
    locked: () => vaultLocked() && provider() === "p",
    error: () => "",
    run: () => undefined,
    queue: () => [],
    providers: () =>
      ready()
        ? [
            { id: "p", name: "Provider", enabled: true, models: [model] },
            {
              id: "local",
              name: "Local",
              enabled: true,
              models: [{ ...model, name: "Offline" }],
            },
          ]
        : [],
    model: () => model,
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
      templates: [{ id: "example", name: "sample", content: "sample prompt" }],
    }),
    current: () => ({
      id: String(created()),
      providerId: provider(),
      model: "demo",
      targets: [],
      messages: [],
      mode: mode(),
      draft: draft(),
    }),
    setDraft: draft.set,
    totals: () => ({}),
    clear: () => {
      clears.set(clears() + 1);
      draft.set("");
    },
    setMode: mode.set,
    send: () => {
      sends.set(sends() + 1);
      draft.set("");
    },
    create: () => {
      created.set(created() + 1);
      draft.set("");
    },
    sessions: (query = "") =>
      saved()
        .filter((title) => title.includes(query))
        .map((title) => ({
          title,
          id: title,
          model: "demo",
          messages: [],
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
        onUnlock={() => unlocks.set(unlocks() + 1)}
        onOpenKey={() => {}}
        onInsertCommand={() => {}}
        onOpenConsole={() => {}}
      />
    </View>
  );
}
mount(() => (
  <ToastProvider>
    <Fixture />
  </ToastProvider>
));
