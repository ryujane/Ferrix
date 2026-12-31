import { expect, open, test } from "nsh/test";

test("SCAN count keeps an empty draft until a valid count is saved", async () => {
  const app = await open("./settings-target.fixture.tsx", {
    platform: "macos",
    width: 1100,
    height: 850,
  });
  await app.press("settings-category-browser");
  await app.clear("settings-scanCount");
  await app.press("settings-save");
  await app.waitFor("settings-notice");
  expect(app.value("settings-scanCount")).toBe("");
  expect(app.storage()["ferrix.preferences"]).toBe(undefined);
  await app.press("settings-category-advanced");
  await app.press("settings-category-browser");
  expect(app.value("settings-scanCount")).toBe("");
  await app.type("settings-scanCount", "01234");
  expect(app.value("settings-scanCount")).toBe("01234");
  await app.press("settings-save");
  await app.waitUntil(() => app.value("settings-scanCount") === "1234");
  expect(JSON.parse(app.storage()["ferrix.preferences"]).scanCount).toBe(1234);
});

test("SCAN count preserves leading zeros across JSON preview until save", async () => {
  const app = await open("./settings-target.fixture.tsx", {
    platform: "macos",
    width: 1100,
    height: 850,
  });
  await app.press("settings-category-browser");
  const saved = app.value("settings-scanCount");
  await app.clear("settings-scanCount");
  await app.type("settings-scanCount", `0${saved}`);
  await app.press("settings-category-advanced");
  await app.press("settings-category-browser");
  expect(app.value("settings-scanCount")).toBe(`0${saved}`);
  expect(app.enabled("settings-save")).toBe(true);
  await app.press("settings-save");
  await app.waitUntil(() => app.value("settings-scanCount") === saved);
  expect(app.enabled("settings-save")).toBe(false);
});

test("AI unlock clears the settings filter and bypasses an invalid JSON draft", async () => {
  const app = await open("./settings-target.fixture.tsx", {
    platform: "macos",
    width: 1100,
    height: 850,
  });
  await app.type("settings-search", "unmatched-filter");
  await app.press("open-credentials");
  await app.waitFor("credential-unlock");
  expect(app.value("settings-search")).toBe("");

  await app.press("settings-category-advanced");
  await app.type("settings-json", "!");
  await app.press("open-credentials");
  await app.waitFor("credential-unlock");
  await app.press("settings-category-general");
  await app.waitFor("settings-notice");
  expect(app.shows("settings-json")).toBe(true);
  expect(app.storage()["ferrix.preferences"]).toBe(undefined);
});

test("Credential provider refresh keeps a pending choice and switching back clears the password", async () => {
  const app = await open("./settings-target.fixture.tsx", {
    platform: "macos",
    width: 1100,
    height: 850,
  });
  await app.press("open-credentials");
  await app.waitFor("credential-unlock");
  await app.press("credential-provider-native");
  await app.type("credential-master", "test-only");
  await app.press("credential-refresh");
  expect(app.shows("credential-apply")).toBe(true);
  expect(app.shows("credential-unlock")).toBe(false);
  await app.press("credential-provider-keepass");
  expect(app.shows("credential-apply")).toBe(false);
  expect(app.enabled("credential-unlock")).toBe(false);
});

test("AI provider settings link to the locked credential store", async () => {
  const app = await open("./settings-target.fixture.tsx", {
    platform: "macos",
    width: 1100,
    height: 850,
    storage: { "ferrix.language": "en" },
  });
  await app.type("settings-search", "AI");
  await app.press("settings-ai-result");
  await app.waitFor("ai-settings");
  await app.type("settings-search", "unmatched-filter");
  await app.press("ai-settings-unlock");
  await app.waitFor("credential-unlock");
  expect(app.value("settings-search")).toBe("");
});

test("AI provider panel confirms unsavable edits before unlocking credentials", async () => {
  const app = await open("./settings-target.fixture.tsx", {
    platform: "macos",
    width: 1100,
    height: 850,
  });
  await app.press("settings-category-ai");
  await app.press("ai-select-existing");
  await app.type("ai-url", "?invalid");
  await app.press("ai-settings-unlock");
  expect(app.dialogs().length).toBe(1);
  expect(app.value("ai-url")).toContain("?invalid");
  app.onDialog((dialog) => dialog.buttons[1]);
  await app.press("ai-settings-unlock");
  await app.waitFor("credential-unlock");
  expect(app.dialogs().length).toBe(2);
  expect(app.shows("ai-provider-dialog")).toBe(false);
});

for (const [source, unlock] of [
  ["panel", "open-credentials"],
  ["settings", "ai-settings-unlock"],
  ["sidebar", "settings-category-credentials"],
] as const) {
  test(`AI ${source} unlock asks once and keeps cancelled preference edits`, async () => {
    const app = await open("./settings-target.fixture.tsx", {
      platform: "macos",
      width: 1100,
      height: 850,
      storage: { "ferrix.language": "en" },
    });
    await app.press("settings-category-ai");
    await app.press("ai-section-preferences");
    await app.type("ai-instructions", " draft");
    const draft = app.value("ai-instructions");
    expect(draft).toContain("draft");
    await app.type("settings-search", "unmatched-filter");

    app.onDialog((dialog) => dialog.buttons[0]);
    await app.press(unlock);
    expect(app.dialogs().length).toBe(1);
    expect(app.value("ai-instructions")).toBe(draft);
    expect(app.value("settings-search")).toBe("unmatched-filter");

    app.onDialog((dialog) => dialog.buttons[1]);
    await app.press(unlock);
    await app.waitFor("credential-unlock");
    expect(app.dialogs().length).toBe(2);
    expect(app.value("settings-search")).toBe("");
  });
}
