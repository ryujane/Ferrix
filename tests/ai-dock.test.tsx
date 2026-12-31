import { expect, open, test } from "nsh/test";
import theme from "../theme.json";
import { aiDockLayout } from "../src/ai-dock";
import { interfaceLanguage } from "../src/i18n";
import {
  aiShortcutOptions,
  defaultPreferences,
  parsePreferences,
} from "../src/data/preferences";

const options = { width: 1200, height: 680, platform: "macos" as const };

test("title bar switches themes in both directions and opens settings", async () => {
  const app = await open("../app.tsx", {
    ...options, storage: { "ferrix.language": "en" },
  });
  await app.waitFor("theme-switcher");
  expect(app.accessibility("theme-switcher")?.label).toBe("Switch to light theme");
  await app.press("theme-switcher");
  expect(app.viewStyle("title-bar")?.backgroundColor).toBe(theme.cssVars.light.chrome + "ff");
  expect(app.accessibility("theme-switcher")?.label).toBe("Switch to dark theme");
  await app.press("theme-switcher");
  expect(app.viewStyle("title-bar")?.backgroundColor).toBe(theme.cssVars.dark.chrome + "ff");
  await app.press("title-settings");
  await app.waitFor("settings-page");
});

test("AI dock pushes content, retains the draft and saves the resized width", async () => {
  const app = await open("./ai-dock.fixture.tsx", options);
  expect(app.layout("workspace")?.width).toBe(1200);
  expect(app.viewStyle("title-bar")?.backgroundColor).toBe(theme.cssVars.dark.chrome + "ff");
  expect(app.accessibility("ai-toggle")?.label).toContain("AI assistant");
  await app.press("ai-toggle");
  expect(app.layout("workspace")?.width).toBe(800);
  expect(app.accessibility("ai-resize")?.role).toBe("splitter");
  await app.drag("ai-resize", { x: -80 });
  expect(app.layout("workspace")?.width).toBe(720);
  expect(app.storage()["ferrix.ai.panelWidth"]).toBe("480");

  await app.type("draft", "hello");
  await app.waitFor("text:Panel focus");
  await app.keyboard.press("mod+j");
  await app.waitFor("text:Page focus");
  expect(app.layout("workspace")?.width).toBe(1200);
  await app.press("remap");
  await app.keyboard.press("mod+j");
  expect(app.layout("workspace")?.width).toBe(1200);
  await app.keyboard.press("mod+shift+i");
  expect(app.layout("workspace")?.width).toBe(720);
  expect(app.value("draft")).toBe("hello");
});

test("narrow windows overlay the workspace without rewriting the preferred width", async () => {
  const app = await open("./ai-dock.fixture.tsx", {
    ...options, width: 720, storage: { "ferrix.ai.panelWidth": "600" },
  });
  await app.press("ai-toggle");
  expect(app.layout("workspace")?.width).toBe(720);
  expect(app.layout("ai-dock")?.width).toBe(432);
  expect(app.storage()["ferrix.ai.panelWidth"]).toBe("600");
  expect(aiDockLayout(1200, 100).width).toBe(320);
  expect(aiDockLayout(1200, 900).width).toBe(720);
  expect(aiDockLayout(480, 400).width).toBe(320);
  expect(aiDockLayout(300, 400).width).toBe(300);
});

test("legacy preferences restore AI defaults and reject conflicting shortcuts", () => {
  const { aiShortcuts, ...legacy } = defaultPreferences;
  expect(parsePreferences(legacy).aiShortcuts).toEqual(aiShortcuts);
  expect(parsePreferences({ ...legacy, aiShortcuts: { send: "mod+enter" } })
    .aiShortcuts).toEqual({ ...aiShortcuts, send: "mod+enter" });
  expect(() => parsePreferences({ ...legacy, aiShortcuts: { toggle: "mod+s" } }))
    .toThrow("settings.invalidAiShortcut");
  const keys = Object.values(aiShortcutOptions).flat();
  expect(new Set(keys).size).toBe(keys.length);
  expect(keys).not.toContain("mod+shift+j");
});

test("AI shortcuts map Mod+L to input focus and omit clearing", () => {
  const { aiShortcuts } = defaultPreferences;
  expect(aiShortcuts.focusInput).toBe("mod+l");
  expect(Object.keys(aiShortcutOptions)).not.toContain("clear");
  const previous = parsePreferences({
    ...defaultPreferences,
    aiShortcuts: { clear: "mod+shift+l", send: "mod+enter" },
  });
  expect(previous.aiShortcuts).toEqual({ ...aiShortcuts, send: "mod+enter" });
  const remapped = parsePreferences({
    ...previous,
    aiShortcuts: { ...previous.aiShortcuts, focusInput: "mod+alt+l" },
  });
  expect(remapped.aiShortcuts.focusInput).toBe("mod+alt+l");
});

test("explicit AI interface language overrides the operating system", () => {
  expect(interfaceLanguage("zh-CN")).toBe("zh");
  expect(interfaceLanguage("en")).toBe("en");
});
