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
      {
        id: "stopped",
        name: "redis_server_info",
        targetId: "a",
        command: "INFO stats",
        status: "cancelled",
        risk: "read",
      },
    ],
    cost: 0,
    durationMs: 100,
  };
  const messages = signal([reply]);
  let toolStep = 0;
  function advanceTools() {
    toolStep++;
    const intro = "Checking Redis.";
    const middle = "Finished reading";
    const tools = reply.tools!.map((tool) => ({
      ...tool,
      contentOffset: intro.length,
      status: toolStep === 1 && tool.id === "t" ? "running" as const : tool.status,
    }));
    if (toolStep > 3) tools.push({
      id: "follow-up", name: "redis_scan_keys", targetId: "a", command: "SCAN 0",
      contentOffset: intro.length + middle.length, status: "done",
    });
    messages.set([{
      ...reply,
      status: toolStep > 3 ? "done" : "streaming",
      content: intro + (toolStep > 2 ? middle : "") + (toolStep > 3 ? "Found two keys." : ""),
      reasoning: "Check the selected DB." + (toolStep > 2 ? "Scan the matching keys." : ""),
      reasoningPositions: [
        { contentOffset: intro.length, toolCount: 0, reasoningOffset: 0 },
        ...(toolStep > 2 ? [{
          contentOffset: intro.length, toolCount: 2, reasoningOffset: "Check the selected DB.".length,
        }] : []),
      ],
      tools,
    }]);
  }
  let step = 0;
  function advanceReply() {
    const chunks = ["", "剩余", "剩余时间"];
    messages.set([
      {
        id: "2",
        role: "user",
        createdAt: 2,
        content: "TTL?",
        providerName: "User provider",
        modelName: "User model",
      },
      {
        id: "3",
        role: "assistant",
        createdAt: 3,
        providerName: "Reply provider",
        modelName: "Reply model",
        usage: step < chunks.length ? undefined : {
          inputTokens: 20675,
          outputTokens: 824,
          cachedTokens: 9118,
          cacheWriteTokens: 0,
          reasoningTokens: 219,
        },
        cost: step < chunks.length ? undefined : 0.003483,
        status: step < chunks.length ? "streaming" : "done",
        content: chunks[step] ?? "剩余时间",
      },
    ]);
    step++;
  }
  const run = signal<AiRun>(),
    output = signal("idle"),
    bound = signal(true);
  const vision = signal("yes");
  const files = signal<AiAttachment[]>([]);
  const ai = {
    current: () => ({
      id: "chat",
      mode: run()?.event?.type === "authorize" || run()?.event?.type === "agentMode"
        ? "ask"
        : "agent",
      providerId: "Example",
      model: "fixture",
      targets: run()?.event?.type === "agentMode" ? [] : [target],
      messages: messages(),
    }),
    run,
    queue: () => [],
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
    enableAgent(id: string) {
      output.set(id + "/agent");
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
          onEdit={(message) => output.set(`edit/${message.id}`)}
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
          <Button testID="advance" onPress={advanceReply}>
            <Text>Next</Text>
          </Button>
          <Button testID="advance-tools" onPress={advanceTools}>
            <Text>Tools</Text>
          </Button>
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
            testID="mode"
            onPress={() => {
              messages.set([{
                ...reply,
                content: "我先确认当前 Redis 连接。",
                status: "streaming",
                tools: [{
                  id: "list", name: "list_sessions", targetId: "", command: "",
                  contentOffset: "我先确认当前 Redis 连接。".length,
                  status: "done", result: "target-1 · Demo · DB 2",
                }],
              }]);
              run.set({
                purpose: "chat",
                event: {
                  type: "agentMode",
                  requestId: "mode",
                  reason: "Set an expiry on the demo key.",
                },
              });
            }}
          >
            <Text>Mode</Text>
          </Button>
          <Button
            testID="history"
            onPress={() =>
              run.set({
                purpose: "chat",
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
            onPress={() => {
              messages.set([{
                ...reply,
                content: "",
                tools: [{
                  id: "selected", name: "switch_connection", targetId: "", command: "",
                  status: "done", result: "Demo · DB 2",
                }],
              }]);
              run.set({
                purpose: "chat",
                event: {
                  type: "authorize",
                  targetId: target.id,
                  requestId: "read",
                },
              });
            }}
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
