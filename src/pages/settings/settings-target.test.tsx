import { expect, open, test } from "nsh/test";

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
  await app.press("text:Unlock KeePass");
  await app.waitFor("credential-unlock");
  expect(app.value("settings-search")).toBe("");
});
