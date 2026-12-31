import { mount, setColorScheme, signal, Text, View } from "nsh";
import { setLocale } from "nsh/i18n";
import { Button, Input } from "nsh/base";
import { AiDock, createAiDock } from "../src/ai-dock";
import { TitleBar } from "../src/components/title-bar";
import { defaultPreferences } from "../src/data/preferences";

function Fixture() {
  setLocale("en");
  const shortcut = signal(defaultPreferences.aiShortcuts.toggle);
  const dock = createAiDock(shortcut, () => { throw new Error("Storage failed"); });
  return (
    <View class="flex-1">
      <TitleBar
        aiOpen={dock.visible()}
        aiShortcut={shortcut()}
        onToggleAi={dock.toggle}
        onThemeChange={setColorScheme}
        onSettings={dock.close}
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
