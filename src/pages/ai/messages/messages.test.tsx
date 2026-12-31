import { expect, open, test } from "nsh/test";

const options = { width: 340, height: 940, locale: "en-US" };

test("AI user messages reveal only edit below the bubble on hover", async () => {
  const app = await open("./messages.fixture.tsx", { ...options, platform: "macos" });
  await app.press("advance");
  expect(app.texts("ai-user-message")).toEqual(["TTL?"]);
  expect(app.shows("ai-message-edit")).toBe(false);
  const bubble = app.layout("ai-user-message")!;
  const reply = app.layout("ai-assistant-message")!;
  await app.hover("ai-user-message");
  expect(app.count("ai-message-copy")).toBe(1);
  expect(app.count("ai-message-branch")).toBe(1);
  expect(app.count("ai-message-regenerate")).toBe(1);
  expect(app.layout("ai-message-edit")!.y >= bubble.y + bubble.height).toBe(true);
  expect(app.layout("ai-assistant-message")!.y).toBe(reply.y);
  await app.hover("ai-message-edit");
  expect(app.shows("ai-message-edit")).toBe(true);
  await app.hover("ai-assistant-message");
  expect(app.shows("ai-message-edit")).toBe(false);
  await app.hover("ai-user-message");
  await app.press("ai-message-edit");
  expect(app.texts("ai-user-message")).toEqual(["TTL?"]);
  expect(app.texts()).toContain("edit/2");
});

test("AI displays each reply fragment before completion", async () => {
  const app = await open("./messages.fixture.tsx", options);
  await app.press("advance");
  await app.press("advance");
  expect(app.texts()).toContain("剩余");
  await app.press("advance");
  expect(app.texts()).toContain("剩余时间");
  await app.press("advance");
  expect(app.texts()).toContain("剩余时间");
  expect(app.texts()).toContain(
    "↑ 20675 ↓ 824 tokens · Cached 9118 · Reasoning tokens 219 · $0.003483",
  );
});

test("AI collapses the tool list when the last call finishes and respects reopening", async () => {
  const app = await open("./messages.fixture.tsx", options);
  expect(app.count("ai-tool-toggle-t")).toBe(0);
  await app.press("advance-tools");
  await app.press("ai-reasoning-1");
  await app.press("ai-tool-toggle-t");
  expect(app.texts()).toContain("GET demo");
  await app.press("advance-tools");
  expect(app.count("ai-tool-toggle-t")).toBe(0);
  expect(app.count("ai-tool-toggle-stopped")).toBe(0);
  await app.press("ai-tools-toggle");
  await app.press("advance-tools");
  expect(app.texts()).toContain("Finished reading");
  expect(app.texts()).toContain("Check the selected DB.");
  expect(app.texts().includes("Scan the matching keys.")).toBe(false);
  await app.press("ai-reasoning-2");
  await app.press("advance-tools");
  const text = app.texts("ai-assistant-message").join(" ");
  expect(text.match(/Checking Redis\.|Check the selected DB\.|Scan the matching keys\.|Tools · \d\/\d|Finished reading|Found two keys\./g)).toEqual([
    "Checking Redis.", "Check the selected DB.", "Tools · 2/2", "Scan the matching keys.",
    "Finished reading", "Tools · 1/1", "Found two keys.",
  ]);
  expect(app.count("ai-tool-key")).toBe(1);
  expect(app.count("ai-tool-toggle-follow-up")).toBe(0);
});

test("AI code insertion, opening and target selection never approve commands", async () => {
  const app = await open("./messages.fixture.tsx", options);
  expect(app.texts().join(" ")).toContain("Tokens unknown · $0 · 100 ms");
  await app.press("ai-code-insert");
  expect(app.texts()).toContain("insert/GET demo");
  await app.press("ai-code-open");
  expect(app.texts()).toContain("open");
  await app.press("ai-tools-toggle");
  expect(app.count("ai-tool-key")).toBe(0);
  await app.press("ai-tool-toggle-stopped");
  expect(app.texts()).toContain("INFO stats");
  expect(app.count("ai-tool-key")).toBe(0);
  await app.press("ai-tool-toggle-t");
  expect(app.texts()).toContain("INFO stats");
  expect(app.count("ai-tool-key")).toBe(1);
  await app.press("ai-tool-toggle-stopped");
  expect(app.texts().includes("INFO stats")).toBe(false);
  await app.press("ai-tools-toggle");
  expect(app.count("ai-tool-toggle-stopped")).toBe(0);
  expect(app.count("ai-tool-toggle-t")).toBe(0);
  expect(app.count("ai-tool-key")).toBe(0);
  await app.press("ai-tools-toggle");
  expect(app.texts().includes("INFO stats")).toBe(false);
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

test("AI Agent mode consent cannot approve a command or a read", async () => {
  const app = await open("./messages.fixture.tsx", options);
  await app.press("mode");
  await app.press("ai-tools-toggle");
  expect(app.texts().includes("target-1 · Demo · DB 2")).toBe(false);
  await app.press("ai-tool-toggle-list");
  expect(app.texts()).toContain("target-1 · Demo · DB 2");
  await app.press("ai-tool-toggle-list");
  expect(app.texts().includes("target-1 · Demo · DB 2")).toBe(false);
  expect(app.count("ai-authorize-once")).toBe(0);
  expect(app.count("ai-approve")).toBe(0);
  await app.press("ai-deny");
  expect(app.texts()).toContain("mode/deny");
  await app.press("mode");
  await app.press("ai-switch-agent");
  expect(app.texts()).toContain("mode/agent");
});

test("AI cross-provider consent cannot grant session-wide Redis access", async () => {
  const app = await open("./messages.fixture.tsx", options);
  await app.press("history");
  expect(app.count("ai-authorize-session")).toBe(0);
  await app.press("ai-authorize-once");
  expect(app.texts()).toContain("history/once");
  await app.press("authorize");
  await app.press("ai-tools-toggle");
  expect(app.texts().includes("Demo · DB 2")).toBe(false);
  await app.press("ai-tool-toggle-selected");
  expect(app.texts()).toContain("Demo · DB 2");
  await app.press("ai-authorize-once");
  expect(app.texts()).toContain("read/once");
  await app.press("authorize");
  await app.press("ai-authorize-session");
  expect(app.texts()).toContain("read/session");
});
