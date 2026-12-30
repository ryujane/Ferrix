import { mount, signal, Text, View } from "nsh";
import { Button, Input } from "nsh/base";
import { AiDock, createAiDock } from "./ai-dock";
import { TitleBar } from "./components/title-bar";
import { defaultPreferences } from "./data/preferences";

function Fixture() {
  const shortcut = signal(defaultPreferences.aiShortcuts.toggle);
  const dock = createAiDock(shortcut, () => { throw new Error("Storage failed"); });
  return (
    <View class="flex-1">
      <TitleBar
        aiOpen={dock.visible()}
        aiRunning={2}
        aiPending={1}
        aiShortcut={shortcut()}
        onToggleAi={dock.toggle}
      />
      <View class="relative flex-1 flex-row">
        <View class="flex-1 min-w-0" testID="workspace">
          <Button testID="remap" onPress={() => shortcut.set("mod+shift+i")}>
            <Text>Remap</Text>
          </Button>
          <Text>{dock.focused() ? "Panel focus" : "Page focus"}</Text>
        </View>
        <AiDock dock={dock}>
          <Input testID="draft" class="h-10" />
        </AiDock>
      </View>
    </View>
  );
}

mount(Fixture);
