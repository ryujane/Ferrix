import { expect, open, test } from "nsh/test";

const options = { width: 340, height: 940, locale: "en-US" };

test("AI code insertion, opening and target selection never approve commands", async () => {
  const app = await open("./messages.fixture.tsx", options);
  expect(app.texts().join(" ")).toContain("Tokens unknown · $0 · 100 ms");
  await app.press("ai-code-insert");
  expect(app.texts()).toContain("insert/GET demo");
  await app.press("ai-code-open");
  expect(app.texts()).toContain("open");
  await app.press("ai-tool-key");
  expect(app.texts()).toContain("2/demo");
  await app.press("ai-code-request");
  expect(app.count("ai-approve")).toBe(0);
  await app.press("Demo · DB 2");
  expect(app.texts()).toContain("a/GET demo");
  expect(app.texts().join(" ")).toContain("pttlMs");
  expect(app.enabled("ai-approve")).toBe(true);
  await app.press("unbind");
  expect(app.enabled("ai-approve")).toBe(false);
  expect(app.count("ai-tool-key")).toBe(0);
  await app.press("ai-deny");
  expect(app.texts()).toContain("review/false");
  expect(app.openedUrls()).toEqual([]);
});

test("AI attachments support file selection, inline preview and removal", async () => {
  const app = await open("./messages.fixture.tsx", options);
  // NSH 0.9 AppKit does not intercept the native file dialog.
  let intercepted = true;
  try {
    app.picks();
  } catch (error) {
    if ((error as { code?: string }).code !== "ERR_NSH_TEST_UNSUPPORTED")
      throw error;
    intercepted = false;
  }
  if (intercepted) {
    app.onPick(() => [
      { name: "sample.csv", data: new TextEncoder().encode("key,value") },
    ]);
  }
  await app.press(intercepted ? "add" : "add-fixture");
  await app.waitFor("sample.csv");
  if (intercepted) {
    const picks = app.picks();
    expect(picks.length).toBe(1);
    expect(picks[0].kind).toBe("files");
    expect(picks[0].maxSize).toBe(5 * 1024 * 1024);
    expect(picks[0].filters[0].extensions).toContain("csv");
  }
  await app.press("sample.csv");
  expect(app.texts()).toContain("key,value");
  await app.press("ai-attachment-remove");
  expect(app.count("ai-attachments")).toBe(0);
});

test("AI image paste observes the selected model vision capability", async () => {
  const app = await open("./messages.fixture.tsx", options);
  const content = { files: ["icon.png"] };
  await app.paste("paste", content);
  expect(app.count("ai-attachments")).toBe(1);
  await app.press("ai-attachment-remove");
  await app.press("no-vision");
  await app.paste("paste", content);
  expect(app.count("ai-attachments")).toBe(0);
  expect(app.dialogs().length).toBe(1);
});

test("AI cross-provider consent cannot grant session-wide Redis access", async () => {
  const app = await open("./messages.fixture.tsx", options);
  await app.press("history");
  expect(app.count("ai-authorize-session")).toBe(0);
  await app.press("ai-authorize-once");
  expect(app.texts()).toContain("history/once");
  await app.press("authorize");
  await app.press("ai-authorize-session");
  expect(app.texts()).toContain("read/session");
});
