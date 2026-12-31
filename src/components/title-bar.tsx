import { colorScheme, keymap, token, View, Text, type JSX } from "nsh";
import { Logo } from "./logo";
import { IconButton } from "./icon-button";
import { t } from "../i18n";
import type { ThemePreference } from "../data/preferences";
import { titleBarArea } from "../utils/window";

export function TitleBar(props: {
  children?: JSX.Element;
  aiOpen: boolean;
  aiShortcut: string;
  onToggleAi: () => void;
  onThemeChange: (theme: ThemePreference) => void;
  onSettings: () => void;
}) {
  const area = () => titleBarArea();
  const nextTheme = () => colorScheme() === "dark" ? "light" : "dark";
  return (
    <View
      testID="title-bar"
      desktop={{ windowDrag: true }}
      class="shrink-0 flex-row items-center gap-2 bg-chrome"
      style={{
        paddingLeft: Math.max(area().left + 8, 12),
        paddingRight: Math.max(area().right + 8, 12),
        height: area().height || 38,
      }}
    >
      <Logo size={32} />
      <Text class="mr-4 text-(--text-size-14)/(--line-height-20) font-semibold text-foreground">Ferrix</Text>
      <View class="flex-1" />
      {props.children}
      <View desktop={{ windowDrag: false }} class="shrink-0 flex-row items-center gap-1">
        <IconButton
          testID="ai-toggle"
          label={`${t("settings.categories.ai")} · ${keymap.label(props.aiShortcut)}`}
          icon="bot"
          selected={props.aiOpen}
          color={token(props.aiOpen ? "primary" : "steel")}
          onPress={props.onToggleAi}
        />
        <IconButton
          testID="theme-switcher"
          label={t(`theme.switchTo.${nextTheme()}`)}
          icon={nextTheme() === "light" ? "sun" : "moon"}
          onPress={() => props.onThemeChange(nextTheme())}
        />
        <IconButton
          testID="title-settings"
          label={`${t("navigation.settings")} · ${keymap.label("mod+,")}`}
          icon="settings"
          onPress={props.onSettings}
        />
      </View>
    </View>
  );
}
