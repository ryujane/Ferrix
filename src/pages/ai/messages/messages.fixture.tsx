import { mount, signal, Text, View, type PickerModule } from "nsh";
import { setLocale } from "nsh/i18n";
import { Button, Input } from "nsh/base";
import { ToastProvider } from "../../../components/toast";
import type {
  AiAttachment,
  AiMessage,
  AiTarget,
} from "../../../data/ai/contract";
import type { AiRun, AiState } from "../../../data/ai/state";
import {
  addAttachment,
  AiAttachments,
  pasteAttachments,
  pasteMaxSize,
} from "../attachments";
import { AiMessages } from "../messages";

// NSH 0.9 only honors app.onPick headless. Supply just the system dialog's
// result so both hosts exercise the same import, validation and preview.
const picker: Pick<PickerModule, "pickFiles"> = {
  async pickFiles() {
    const file = new File(["key,value"], "sample.csv", { type: "text/csv" });
    return [
      { file, name: file.name, type: file.type, size: file.size, status: "read" },
    ];
  },
};

function Fixture() {
  setLocale("en");
  const target: AiTarget = {
    id: "a",
    connectionId: "connection",
    name: "Demo",
    database: 2,
    generation: "g",
  };
  const reply: AiMessage = {
    id: "1",
    role: "assistant",
    createdAt: 1,
    status: "done",
    content:
      "## Example\n\n|A|B|\n|-|-|\n|1|2|\n\n```redis\nGET demo\n```\n\n![alt](https://example.invalid/image.png)",
    tools: [
      {
        id: "t",
        name: "redis",
        targetId: "a",
        command: "GET demo",
        status: "done",
        key: "demo",
      },
    ],
    cost: 0,
    durationMs: 100,
  };
  const run = signal<AiRun>(),
    output = signal("idle"),
    bound = signal(true);
  const vision = signal("yes");
  const files = signal<AiAttachment[]>([]);
  const ai = {
    current: () => ({
      id: "chat",
      mode: "agent",
      providerId: "Example",
      model: "fixture",
      targets: [target],
      messages: [reply],
    }),
    run,
    target: () => target,
    bound,
    locked: () => false,
    providers: () => [],
    attachments: files,
    model: () => ({ vision: vision() }),
    attach(item: AiAttachment) {
      files.set([...files(), item]);
      return true;
    },
    detach(id: string) {
      files.set(files().filter((file) => file.id !== id));
    },
    command(id: string, text: string) {
      output.set(id + "/" + text);
      run.set({
        purpose: "command",
        startedAt: 2,
        plan: "",
        event: {
          type: "approve",
          requestId: "review",
          tool: {
            id: "review",
            targetId: id,
            command: text,
            risk: "unknown",
            status: "pending",
            name: "redis",
            before: '{"pttlMs":42}',
            after: "preview",
          },
        },
      });
    },
    authorize(id: string, scope: string) {
      output.set(id + "/" + scope);
      run.set(undefined);
    },
    approve(id: string, allow: boolean) {
      output.set(id + "/" + allow);
      run.set(undefined);
    },
  } as unknown as AiState;
  return (
    <ToastProvider>
      <View class="flex-1 bg-workspace">
        <AiMessages
          ai={ai}
          onOpenKey={(dest, key) => output.set(dest.database + "/" + key)}
          onInsertCommand={(text) => output.set("insert/" + text)}
          onOpenConsole={() => output.set("open")}
        />
        <AiAttachments ai={ai} />
        <Input
          testID="paste"
          pasteMaxSize={pasteMaxSize}
          onPaste={(e) => void pasteAttachments(ai, e)}
          class="h-8"
        />
        <View class="flex-row gap-2">
          <Button testID="add" onPress={() => void addAttachment(ai)}>
            <Text>Add</Text>
          </Button>
          <Button
            testID="add-fixture"
            onPress={() => void addAttachment(ai, picker)}
          >
            <Text>Add fixture</Text>
          </Button>
        </View>
        <Button testID="unbind" onPress={() => bound.set(false)}>
          <Text>Unbind</Text>
        </Button>
        <Button testID="no-vision" onPress={() => vision.set("no")}>
          <Text>Text only</Text>
        </Button>
        <View class="flex-row gap-2">
          <Button
            testID="history"
            onPress={() =>
              run.set({
                purpose: "chat",
                startedAt: 3,
                plan: "",
                event: {
                  type: "history",
                  providerId: "Example",
                  requestId: "history",
                },
              })
            }
          >
            <Text>History</Text>
          </Button>
          <Button
            testID="authorize"
            onPress={() =>
              run.set({
                purpose: "chat",
                startedAt: 4,
                plan: "",
                event: {
                  type: "authorize",
                  targetId: target.id,
                  requestId: "read",
                },
              })
            }
          >
            <Text>Read</Text>
          </Button>
        </View>
        <Text>{output()}</Text>
      </View>
    </ToastProvider>
  );
}

mount(Fixture);
