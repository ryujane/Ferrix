import { mount, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { defaultAiPreferences } from "../../data/ai/contract";
import { createAiContext } from "../../data/ai/context";
import type { ConnectionHub } from "../../data/connections/connection-state";
import { createConsoleState } from "./console-state";
import type { WorkspaceState } from "./workspace-state";

function Fixture() {
  const activeId = signal<string | undefined>("other");
  const target = { id: "t", connectionId: "redis", name: "test", generation: "1", database: 3 };
  const result = signal("");
  const opens = signal(0);
  const drafts = signal(0);
  const session = {
    getInfo: () => ({ mode: "Standalone", closed: false, generation: "1", database: 0 }),
    openConsole: () => {
      opens.set(opens() + 1);
      throw new Error("Unexpected console connection");
    },
  };
  const console = createConsoleState({
    database: () => 0, session, switching: () => false,
  } as unknown as WorkspaceState);
  const context = createAiContext({
    hub: {
      live: () => [{ id: "redis", name: "test", session }],
      activeId,
    } as unknown as ConnectionHub,
    ai: {
      preferences: () => ({ ...defaultAiPreferences, redactKeys: ["private:*"] }),
      target: () => target,
      bound: () => true,
      quick(_, files) {
        drafts.set(drafts() + 1);
        const data = files?.[0].data ?? "";
        if (data.length === 8192 && !data.includes("unseen")) result.set("clipped");
        else result.set(data.includes("public") && !data.includes("hidden") ? "masked" : "unexpected");
      },
    },
    error: () => result.set("blocked"),
    openKey: (id, db, key) => result.set(id + "/" + db + "/" + new TextDecoder().decode(key)),
    openConsole: () => result.set("opened"),
  });
  context.registerConsole(session, console.prepareDraft);
  return (
    <View>
      <Button testID="jump" onPress={() => context.onOpenKey(target, "键:一")}><Text>Jump</Text></Button>
      <Button testID="stale" onPress={() => context.onOpenKey({ ...target, generation: "0" }, "x")}><Text>Stale</Text></Button>
      <Button testID="wrong-db" onPress={() => context.onOpenKey({ ...target, database: 4 }, "x")}><Text>Wrong DB</Text></Button>
      <Button testID="insert" onPress={() => context.onInsertCommand("GET k", target)}><Text>Insert</Text></Button>
      <Button testID="replace" onPress={() => context.onInsertCommand("DEL k", target)}><Text>Replace</Text></Button>
      <Button testID="open" onPress={() => context.onOpenConsole(target)}><Text>Open</Text></Button>
      <Button testID="preview" onPress={() => context.quick("key", {
        items: [{ key: "public" }, { key: "private:1", value: "hidden" }],
      })}><Text>Preview</Text></Button>
      <Button testID="clip" onPress={() => context.quick("selection", { value: "x".repeat(10000) + "unseen" })}><Text>Clip</Text></Button>
      <Button testID="partial" onPress={() => context.quick("selection", { value: "hidden" }, undefined, '{"password":"hidden"}')}><Text>Partial</Text></Button>
      <Text>{result()}</Text>
      <Text>{`${activeId()} DB${console.targetDatabase()} [${console.input()}] opens=${opens()} drafts=${drafts()}`}</Text>
    </View>
  );
}

mount(Fixture);
