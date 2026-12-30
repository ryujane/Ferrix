import { mount, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { setLocale } from "nsh/i18n";
import { ToastProvider } from "../src/components/toast";
import type { AiState } from "../src/data/ai/state";
import type { AiContextActions } from "../src/data/ai/context";
import { AiPanel } from "../src/pages/ai/panel";

// Deliberately no store, Redis or provider calls. The fixture exposes sends
// and session changes independently of the composer's text.
function Fixture() {
  setLocale("en");
  const draft = signal(""),
    sends = signal(0),
    clears = signal(0),
    created = signal(0),
    references = signal(0);
  const ready = signal(false),
    mode = signal("ask"),
    custom = signal(false);
  const model = { name: "Demo", id: "demo", enabled: true };
  const ai = {
    loading: () => false,
    locked: () => false,
    error: () => "",
    run: () => undefined,
    queue: () => [],
    providers: () =>
      ready()
        ? [{ id: "p", name: "Provider", enabled: true, models: [model] }]
        : [],
    model: () => model,
    attachments: () => [],
    context: () => ({ tokens: 1, limit: 100, ratio: 0.01 }),
    preferences: () => ({
      templates: [{ id: "example", name: "sample", content: "sample prompt" }],
    }),
    current: () => ({
      id: String(created()),
      providerId: "p",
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
    sessions: () => [],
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
      <Text testID="clears">{String(clears())}</Text>
      <Text testID="calls">
        {[sends(), created(), references(), mode()].join("/")}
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
