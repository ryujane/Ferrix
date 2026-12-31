import { expect, open, test } from "nsh/test";
import type { AiProvider, AiSession } from "../src/data/ai/contract";
import {
  databaseNumber,
  groupHistory,
  modelGroups,
  parseNumbers,
  trigger,
} from "../src/pages/ai/panel-values";

const panel = () =>
  open("./ai-panel.fixture.tsx", {
    width: 320,
    height: 650,
    platform: "macos",
  });

test("AI setup opens settings and panel shortcuts respect input focus", async () => {
  const app = await panel();
  expect(app.shows("ai-composer")).toBe(false);
  await app.press("ai-settings-link");
  await app.type("ai-composer", "draft");
  await app.keyboard.press("mod+shift+h");
  expect(app.shows("ai-history-search")).toBe(true);
  await app.press("ai-history");
  expect(app.value("ai-composer")).toBe("draft");
  await app.type("outside", "x");
  await app.keyboard.press("mod+n");
  expect(app.texts()).toContain("calls=0/0/0/ask");
  await app.type("ai-composer", "!");
  await app.keyboard.press("mod+n");
  expect(app.texts()).toContain("calls=0/1/0/ask");
});

test("AI file paste never inserts paths into the prompt, including after removal", async () => {
  const app = await panel();
  await app.press("ai-settings-link");
  await app.type("ai-composer", "Example ");
  await app.paste("ai-composer", { text: "plain" });
  const uris = ["file:///tmp/ferrix-panel/sample.csv"];
  await app.paste("ai-composer", { uris });
  await app.waitFor("ai-attachment-remove");
  expect(app.value("ai-composer")).toBe("Example plain");
  await app.press("ai-attachment-remove");
  expect(app.value("ai-composer")).toBe("Example plain");

  // Some pasteboards offer the path itself as an alternate text payload.
  await app.press("lock");
  await app.paste("ai-composer", {
    uris,
    text: "/tmp/ferrix-panel/sample.csv",
  });
  expect(app.shows("ai-attachment-remove")).toBe(false);
  expect(app.value("ai-composer")).toBe("Example plain");
});

test("AI failed attachment reads cannot paste a fallback path", async () => {
  const app = await panel();
  app.onDialog((dialog) => dialog.buttons[0]);
  await app.press("ai-settings-link");
  await app.type("ai-composer", "Keep me");
  await app.paste("ai-composer", {
    uris: ["file:///tmp/ferrix-panel/missing.csv"],
    text: "/tmp/ferrix-panel/missing.csv",
  });
  await app.waitUntil(() => app.dialogs().length === 1);
  expect(app.shows("ai-attachment-remove")).toBe(false);
  expect(app.value("ai-composer")).toBe("Keep me");
});

test("AI text paste replaces the selection and keeps multiline text verbatim", async () => {
  const app = await panel();
  await app.press("ai-settings-link");
  await app.type("ai-composer", "old");
  await app.keyboard.press("mod+a");
  const text = "Redis 示例\n/tmp/intentional.csv";
  await app.paste("ai-composer", { text });
  expect(app.value("ai-composer")).toBe(text);
  expect(app.texts()).toContain("calls=0/0/0/ask");
});

test("AI locked vault offers unlock and still allows a credential-free model", async () => {
  const app = await panel();
  await app.press("ai-settings-link");
  await app.press("lock");
  await app.type("ai-composer", "draft");
  expect(app.enabled("ai-send")).toBe(false);
  await app.submit("ai-composer");
  expect(app.texts()).toContain("calls=0/0/0/ask");
  await app.press("ai-unlock");
  expect(app.texts()).toContain("unlocks=1 history=0 saved=2");
  await app.press("ai-model");
  await app.press("text:Offline");
  expect(app.texts()).toContain("Offline");
  expect(app.shows("ai-unlock")).toBe(true);
  expect(app.value("ai-composer")).toBe("draft");
  expect(app.enabled("ai-send")).toBe(true);
  await app.press("ai-send");
  expect(app.texts()).toContain("calls=1/0/0/ask");
});

test("AI locked history allows deleting one chat without clearing the others", async () => {
  const app = await panel();
  await app.press("ai-settings-link");
  await app.press("lock");
  await app.press("ai-history");
  await app.press("ai-history-delete-Alpha");
  expect(app.texts()).toContain("unlocks=0 history=0 saved=2");
  await app.press("ai-history-confirm-Alpha");
  expect(app.shows("ai-session-Alpha")).toBe(false);
  expect(app.shows("ai-session-Beta")).toBe(true);
  expect(app.texts()).toContain("demo · Draft");
  expect(app.texts()).toContain("unlocks=0 history=0 saved=1");
});

test("AI locked history remains searchable and clearing all requires confirmation", async () => {
  const app = await panel();
  await app.press("ai-settings-link");
  await app.press("lock");
  await app.press("ai-history");
  await app.type("ai-history-search", "Alpha");
  expect(app.shows("ai-session-Alpha")).toBe(true);
  expect(app.shows("ai-session-Beta")).toBe(false);
  await app.press("ai-clear-history");
  await app.press("ai-clear-history-cancel");
  expect(app.texts()).toContain("unlocks=0 history=0 saved=2");
  expect(app.value("ai-history-search")).toBe("Alpha");
  await app.press("ai-clear-history");
  await app.press("ai-clear-history-confirm");
  expect(app.texts()).toContain("unlocks=0 history=1 saved=0");
  expect(app.enabled("ai-clear-history")).toBe(false);
  expect(app.texts()).toContain("clears=0");
});

test("AI target picker manages multiple databases without leaving the draft", async () => {
  const app = await panel();
  await app.press("ai-settings-link");
  await app.type("ai-composer", "Compare these databases");
  await app.press("ai-targets");
  await app.waitFor("ai-target-search");
  expect(app.shows("ai-composer")).toBe(true);
  await app.type("ai-target-search", "CACHE");
  expect(app.shows("ai-target-db-local")).toBe(false);
  await app.press("ai-target-add-cache");
  await app.waitFor("ai-target-remove-cache-0");
  expect(app.enabled("ai-target-add-cache")).toBe(false);
  // Adding a DB selects the number for the next entry.
  await app.keyboard.press("backspace");
  expect(app.value("ai-target-db-cache")).toBe("");
  expect(app.enabled("ai-target-add-cache")).toBe(false);
  await app.keyboard.press("3");
  await app.press("ai-target-add-cache");
  await app.waitFor("ai-target-remove-cache-3");
  expect(app.shows("ai-target-remove-cache-0")).toBe(true);
  await app.keyboard.press("escape");
  expect(app.shows("ai-target-search")).toBe(false);
  expect(app.value("ai-composer")).toBe("Compare these databases");
  await app.press("ai-options");
  await app.press("ai-targets");
  await app.waitFor("ai-target-db-local");
  await app.press("ai-target-remove-cache-0");
  await app.press("text:Done");
  await app.press("ai-options");
  expect(app.texts("ai-targets")).toContain("Order cache · DB3");
  expect(app.value("ai-composer")).toBe("Compare these databases");
});

test("AI model picker folds providers independently and searches hidden models above the draft", async () => {
  const app = await panel();
  await app.press("ai-settings-link");
  await app.type("ai-composer", "Keep this draft");
  await app.press("ai-model");
  expect(app.shows("ai-composer")).toBe(true);
  expect(app.accessibility("ai-model-option-p-demo")?.selected).toBe(true);
  expect(app.accessibility("ai-model-option-local-demo")?.selected).toBe(false);
  await app.press("ai-model-provider-local");
  expect(app.shows("ai-model-option-local-demo")).toBe(false);
  expect(app.shows("ai-model-option-p-demo")).toBe(true);
  await app.type("ai-model-search", "LOCAL");
  expect(app.shows("ai-model-option-p-demo")).toBe(false);
  expect(app.shows("ai-model-option-local-demo")).toBe(true);
  await app.clear("ai-model-search");
  expect(app.shows("ai-model-option-local-demo")).toBe(false);
  await app.press("ai-model-provider-local");
  await app.press("ai-model-option-local-demo");
  expect(app.shows("ai-model-search")).toBe(false);
  expect(app.texts()).toContain("Offline");
  expect(app.value("ai-composer")).toBe("Keep this draft");
  await app.keyboard.press("mod+shift+m");
  expect(app.accessibility("ai-model-option-local-demo")?.selected).toBe(true);
  await app.type("ai-model-search", "nothing matches");
  expect(app.texts()).toContain("No matches");
  await app.keyboard.press("escape");
  expect(app.shows("ai-model-search")).toBe(false);
  expect(app.value("ai-composer")).toBe("Keep this draft");
});

test("AI model picker opens from a slash command and closes on model management", async () => {
  const app = await panel();
  await app.press("ai-settings-link");
  await app.type("ai-composer", "/model");
  await app.submit("ai-composer");
  await app.press("ai-manage-models");
  expect(app.shows("ai-model-search")).toBe(false);
  expect(app.value("ai-composer")).toBe("");
  expect(app.texts()).toContain("calls=0/0/0/ask");
});

test("AI focus shortcut returns from history without clearing the draft", async () => {
  const app = await panel();
  await app.press("ai-settings-link");
  await app.type("ai-composer", "draft");
  await app.keyboard.press("mod+shift+h");
  await app.type("ai-history-search", "search");
  await app.keyboard.press("mod+l");
  expect(app.shows("ai-clear-confirm")).toBe(false);
  expect(app.value("ai-composer")).toBe("draft");
  expect(app.texts()).toContain("calls=0/0/0/ask");
  await app.keyboard.press("enter");
  expect(app.texts()).toContain("calls=1/0/0/ask");
});

test("AI focus shortcut stays in the panel and follows the shortcut setting", async () => {
  const app = await panel();
  await app.press("ai-settings-link");
  await app.type("ai-composer", "draft");
  await app.type("outside", "custom");
  await app.keyboard.press("mod+shift+l");
  await app.keyboard.press("enter");
  expect(app.value("ai-composer")).toBe("draft");
  await app.press("ai-model");
  await app.type("ai-model-search", "demo");
  await app.keyboard.press("mod+l");
  expect(app.shows("ai-model-search")).toBe(true);
  await app.keyboard.press("mod+shift+l");
  expect(app.value("ai-composer")).toBe("draft");
  expect(app.texts()).toContain("calls=0/0/0/ask");
});

test("AI slash commands summarize, show help and export without leaving chat", async () => {
  const app = await panel();
  await app.press("ai-settings-link");
  await app.type("ai-composer", "Check TTL");
  await app.submit("ai-composer");
  await app.type("ai-composer", "/comp");
  await app.keyboard.press("tab");
  expect(app.value("ai-composer")).toBe("/compact");
  expect(app.texts()).toContain("summaries=0 export=none");
  await app.submit("ai-composer");
  expect(app.texts()).toContain("summaries=1 export=none");
  await app.type("ai-composer", "/help");
  await app.submit("ai-composer");
  expect(app.shows("ai-command-help")).toBe(true);
  expect(app.shows("ai-composer")).toBe(true);
  await app.keyboard.press("escape");
  expect(app.shows("ai-command-help")).toBe(false);
  for (const [label, format] of [["Markdown", "md"], ["JSON", "json"]]) {
    await app.type("ai-composer", "/export");
    await app.submit("ai-composer");
    expect(app.shows("ai-composer")).toBe(true);
    await app.press(`text:${label}`);
    await app.waitFor(`text:summaries=1 export=${format}/true`);
    expect(app.shows("ai-command-export")).toBe(false);
  }
  expect(app.texts("ai-user-message")).toEqual(["Check TTL"]);
  expect(app.texts()).toContain("calls=1/0/0/ask");
});

test("AI settings command opens a dialog over the current chat", async () => {
  const app = await open("./ai-panel.fixture.tsx", {
    width: 960, height: 860, platform: "macos",
  });
  await app.press("ai-settings-link");
  await app.type("ai-composer", "Check TTL");
  await app.submit("ai-composer");
  await app.type("ai-composer", "/settings");
  await app.submit("ai-composer");
  await app.waitFor("ai-provider-search");
  await app.press("ai-chat-settings-close");
  await app.waitFor("ai-composer");
  expect(app.shows("ai-settings")).toBe(false);
  expect(app.texts("ai-user-message")).toEqual(["Check TTL"]);
  expect(app.texts()).toContain("calls=1/0/0/ask");
});

test("AI clear runs in place on slash submission and keeps menu confirmation", async () => {
  const app = await panel();
  await app.press("ai-settings-link");
  await app.type("ai-composer", "draft");
  await app.keyboard.press("mod+l");
  expect(app.shows("ai-clear-confirm")).toBe(false);
  await app.press("ai-options");
  await app.press("text:Clear chat");
  expect(app.shows("ai-clear-confirm")).toBe(true);
  await app.press("text:Back to chat");
  expect(app.value("ai-composer")).toBe("draft");
  await app.submit("ai-composer");
  expect(app.shows("ai-user-message")).toBe(true);
  await app.type("ai-composer", "/cl");
  await app.keyboard.press("tab");
  expect(app.value("ai-composer")).toBe("/clear");
  await app.keyboard.press("escape");
  await app.keyboard.press("enter");
  expect(app.value("ai-composer")).toBe("/clear");
  expect(app.texts()).toContain("clears=0");
  await app.keyboard.press("enter");
  expect(app.shows("ai-clear-confirm")).toBe(false);
  expect(app.shows("ai-user-message")).toBe(false);
  expect(app.texts()).toContain("clears=1");
  expect(app.value("ai-composer")).toBe("");
  expect(app.texts()).toContain("calls=1/0/0/ask");
});

test("AI composer edits a previous message and restores the draft on cancel", async () => {
  const app = await panel();
  await app.press("ai-settings-link");
  await app.type("ai-composer", "TTL?");
  await app.submit("ai-composer");
  await app.type("ai-composer", "keep this draft");
  await app.hover("ai-user-message");
  await app.press("ai-message-edit");
  expect(app.value("ai-composer")).toBe("TTL?");
  await app.keyboard.press("mod+a");
  await app.keyboard.press("backspace");
  expect(app.enabled("ai-send")).toBe(false);
  expect(app.texts("ai-user-message")).toEqual(["TTL?"]);
  await app.press("ai-edit-cancel");
  expect(app.value("ai-composer")).toBe("keep this draft");
  await app.hover("ai-user-message");
  await app.press("ai-message-edit");
  await app.keyboard.press("escape");
  expect(app.value("ai-composer")).toBe("keep this draft");
  await app.hover("ai-user-message");
  await app.press("ai-message-edit");
  await app.clear("ai-composer");
  await app.type("ai-composer", "PTTL?");
  await app.keyboard.press("enter");
  expect(app.texts("ai-user-message")).toEqual(["PTTL?"]);
  expect(app.texts()).toContain("calls=1/1/0/ask");
  expect(app.shows("ai-edit-cancel")).toBe(false);
  expect(app.value("ai-composer")).toBe("");
});

test("AI composer drops edit mode on a new chat", async () => {
  const app = await panel();
  await app.press("ai-settings-link");
  await app.type("ai-composer", "TTL?");
  await app.submit("ai-composer");
  await app.hover("ai-user-message");
  await app.press("ai-message-edit");
  await app.press("ai-new");
  expect(app.shows("ai-edit-cancel")).toBe(false);
  expect(app.value("ai-composer")).toBe("");
});

test("AI composer switches modes without losing or sending the draft", async () => {
  const app = await panel();
  await app.press("ai-settings-link");
  await app.type("ai-composer", "Show key types");
  await app.press("ai-mode");
  await app.press("text:Agent");
  expect(app.value("ai-composer")).toBe("Show key types");
  expect(app.texts()).toContain("calls=0/0/0/agent");
  await app.press("ai-send");
  expect(app.texts()).toContain("calls=1/0/0/agent");
  await app.press("ai-mode");
  await app.press("text:Ask");
  expect(app.texts()).toContain("calls=1/0/0/ask");
});

test("AI composer keeps references, commands and templates local until send", async () => {
  const app = await panel();
  await app.press("ai-settings-link");
  await app.type("ai-composer", "/agent");
  await app.submit("ai-composer");
  expect(app.texts()).toContain("calls=0/0/0/agent");
  await app.type("ai-composer", "/sample");
  await app.submit("ai-composer");
  expect(app.value("ai-composer")).toBe("sample prompt");
  await app.type("ai-composer", " @demo");
  await app.keyboard.press("tab");
  expect(app.texts()).toContain("calls=0/0/1/agent");
  expect(app.value("ai-composer")).toBe("sample prompt ");
  await app.keyboard.press("shift+enter");
  expect(app.value("ai-composer")).toBe("sample prompt \n");
  await app.compose("ai-composer", "ni");
  expect(app.enabled("ai-send")).toBe(false);
  await app.compose("ai-composer", "");
  await app.submit("ai-composer");
  expect(app.texts()).toContain("calls=1/0/1/agent");
});

test("AI composer honors the custom send key and does not intercept it during composition", async () => {
  const app = await panel();
  await app.press("ai-settings-link");
  await app.type("outside", "custom");
  await app.type("ai-composer", "draft");
  await app.keyboard.press("enter");
  expect(app.value("ai-composer")).toBe("draft\n");
  await app.compose("ai-composer", "ni");
  expect(app.enabled("ai-send")).toBe(false);
  await app.compose("ai-composer", "");
  await app.keyboard.press("mod+enter");
  expect(app.texts()).toContain("calls=1/0/0/ask");
});

test("AI triggers do not treat paths, emails or mid-word cursors as commands", () => {
  expect(trigger("/sample", 1)?.kind).toBe("command");
  for (const s of ["a@b", "redis /clear", "/tmp/log", "explain\n/new"])
    expect(trigger(s, s.length)).toBe(undefined);
  expect(trigger("@key", 2)).toBe(undefined);
  expect(trigger("查 @KEY 详情", 6)).toEqual({
    kind: "reference",
    start: 2,
    query: "key",
  });
});

test("AI model options limit the chat reasoning menu to supported levels", async () => {
  const app = await panel();
  await app.press("ai-settings-link");
  await app.press("ai-options");
  await app.press("Parameters and instructions");
  await app.press("ai-session-effort");
  expect(app.texts()).toContain("low");
  expect(app.texts()).toContain("high");
  expect(app.texts()).not.toContain("medium");
  expect(app.texts()).not.toContain("xhigh");
});

test("AI DB and sampling overrides reject malformed or out-of-range values", () => {
  for (const s of ["", "-1", "1e3", "1.5", "2147483648"])
    expect(databaseNumber(s)).toBe(undefined);
  expect(databaseNumber("0")).toBe(0);
  const fields = {
    temperature: "1.5",
    topP: "0",
    thinkingBudget: "",
    maxTokens: "100",
  };
  expect(parseNumbers(fields, true)).toBe(undefined);
  expect(parseNumbers(fields, false)).toEqual({
    temperature: 1.5,
    topP: 0,
    maxTokens: 100,
  });
  expect(parseNumbers({ ...fields, maxTokens: ".5" }, false)).toBe(undefined);
});

test("AI history uses calendar days and recents distinguish endpoints", () => {
  const now = new Date(2026, 0, 1, 0, 5);
  const rows = [
    {
      providerId: "a",
      model: "same",
      messages: [] as AiSession["messages"],
      updatedAt: 0,
      pinned: true,
    },
    {
      providerId: "b",
      model: "same",
      messages: [] as AiSession["messages"],
      updatedAt: now.getTime() - 600000,
    },
  ] as AiSession[];
  expect(groupHistory(rows, now).map(([key]) => key)).toEqual([
    "pinned",
    "yesterday",
  ]);
  const providers = ["a", "b", "c"].map((id) => ({
    id,
    name: id,
    enabled: id !== "c",
    models: [{ name: "Demo", id: "same", enabled: true }],
  })) as AiProvider[];
  const groups = modelGroups(providers, rows, "DEMO");
  expect(groups.recent.map((i) => i.providerId)).toEqual(["b", "a"]);
  expect(groups.groups.map((g) => g.name)).toEqual(["a", "b"]);
});
