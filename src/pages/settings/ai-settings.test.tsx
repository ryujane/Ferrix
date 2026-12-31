import { expect, open, test } from "nsh/test";
import { defaultAiPreferences } from "../../data/ai/contract";
import {
  duplicateProvider,
  editModelFields,
  editProvider,
  fillModel,
  needsCredentials,
  newModel,
  newProvider,
  preferencesIssue,
  providerInput,
  providerIssue,
  sameTarget,
} from "./ai-draft";

test("AI settings copy only non-secret configuration to a disabled, independent provider", () => {
  const source = newProvider("OpenAI", "source");
  source.models = [newModel("m")];
  source.hasApiKey = true;
  source.headers = ["X-Secret"];
  source.proxy = {
    kind: "http",
    host: "example.test",
    port: 8080,
    username: "account",
    hasPassword: true,
  };
  const copy = duplicateProvider(source, "copy");
  expect(copy.id).not.toBe(source.id);
  expect(copy.enabled).toBe(false);
  expect(copy.hasApiKey).toBe(false);
  expect(copy.headers).toEqual([]);
  expect(copy.proxy.hasPassword).toBe(false);
  expect(copy.proxy.username).toBe("");
  copy.models[0].enabled = false;
  expect(source.models[0].enabled).toBe(true);
});

test("AI settings invalidate pending credentials for every destination change", () => {
  const saved = newProvider("OpenAI", "saved");
  saved.headers = ["X-Token"];
  const secret = {
    apiKey: "placeholder",
    headers: { "X-Token": "placeholder" },
    proxyPassword: "placeholder",
  };
  const d = { saved, provider: saved, secret };
  expect(providerInput(editProvider(d, { name: "new" })).secret).toEqual(
    secret,
  );
  for (const patch of [
    { protocol: "responses" as const },
    { fullUrl: true },
    { auth: "none" as const },
    { baseUrl: "https://example.test" },
    ...[
      { host: "host" },
      { kind: "http" as const },
      { port: 80 },
      { username: "name" },
    ].map((change) => ({ proxy: { ...saved.proxy, ...change } })),
  ]) {
    const next = editProvider(d, patch);
    expect(sameTarget(saved, next.provider)).toBe(false);
    expect(next.secret).toEqual({});
    expect(providerInput(next).secret).toEqual({
      apiKey: "",
      proxyPassword: "",
      headers: { "X-Token": "" },
    });
    expect(providerIssue(next)).toBe(
      next.provider.proxy.kind === "http" ? "invalidProxy" : "",
    );
  }
  expect(providerInput({ ...d, secret: {} }).secret).toEqual({});
  expect(providerInput({ ...d, secret: { apiKey: "" } }).secret?.apiKey).toBe(
    "",
  );
});

test("AI settings validate local presets, hidden header values and numeric limits", () => {
  const provider = newProvider("Ollama", "Local");
  const draft = { provider, secret: {} };
  expect(providerIssue(draft)).toBe("");
  for (const baseUrl of [
    "http://example.test/v1",
    "https://user:pass@example.test/v1",
    "https://example.test/v1#bad",
    "https://example.test?key=bad",
  ]) {
    expect(providerIssue(editProvider(draft, { baseUrl }))).toBe("invalidUrl");
  }
  expect(providerIssue(editProvider(draft, { headers: ["X-Tenant"] }))).toBe(
    "missingHeader",
  );
  expect(providerIssue(editProvider(draft, { timeoutMs: NaN }))).toBe(
    "invalidTimeout",
  );
  const models = [{ ...newModel("m"), topP: 1.2 }];
  expect(providerIssue(editProvider(draft, { models }))).toBe("invalidModel");
  expect(preferencesIssue({ ...defaultAiPreferences, historyDays: -1 })).toBe(
    "invalidDays",
  );
  expect(
    preferencesIssue({
      ...defaultAiPreferences,
      templates: [{ id: "1", name: "", content: "demo" }],
    }),
  ).toBe("invalidTemplate");
});

const fixture = (width = 720) =>
  open("./ai-settings.fixture.tsx", {
    platform: "macos",
    width,
    height: 880,
    locale: "en",
  });

test("AI settings save a preset only on edit and support adding a model", async () => {
  const app = await fixture();
  await app.type("ai-provider-search", "anthropic");
  await app.press("ai-select-preset-Anthropic");
  expect(app.texts()).toContain("idle");
  await app.press("ai-provider-enabled");
  await app.waitFor("ai-copy-provider");
  expect(app.accessibility("ai-provider-enabled")?.checked).toBe("true");
  expect(app.shows("ai-select-preset-Anthropic")).toBe(false);
  await app.type("ai-key", "new-secret");
  await app.submit("ai-key");
  await app.waitFor("text:replaced");
  expect(app.value("ai-key")).toBe("");
  expect(app.shows("ai-key-clear")).toBe(true);
  await app.press("ai-summary-add-model");
  await app.waitFor("ai-model-dialog");
  expect(app.shows("ai-level-xhigh")).toBe(false);
  await app.type("ai-model-id", "example-model");
  await app.press("ai-add-model");
  expect(app.enabled("ai-test-example-model")).toBe(true);
});

test("AI settings reset model capabilities without losing manual prices", async () => {
  const app = await fixture();
  await app.press("ai-adjust-mock");
  await app.press("ai-embedding");
  await app.press("ai-level-high");
  await app.type("ai-cacheWrite", "0.");
  await app.type("ai-cacheWrite", "25");
  await app.press("ai-model-dialog-close");
  await app.press("ai-adjust-mock");
  expect(app.accessibility("ai-embedding")?.checked).toBe("true");
  expect(app.accessibility("ai-level-high")?.selected).toBe(true);
  await app.press("ai-reset-capabilities");
  await app.press("ai-model-dialog-close");
  await app.press("ai-adjust-mock");
  expect(app.accessibility("ai-embedding")?.checked).toBe("false");
  expect(app.accessibility("ai-level-high")?.selected).toBe(false);
  expect(app.value("ai-cacheWrite")).toBe("0.25");
});

test("AI settings reject duplicate model IDs and invalid limits without losing a model draft", async () => {
  const app = await fixture();
  await app.press("ai-summary-add-model");
  await app.type("ai-model-id", "mock");
  await app.press("ai-add-model");
  expect(app.shows("ai-model-dialog")).toBe(true);
  await app.press("ai-model-dialog-close");
  await app.press("ai-adjust-mock");
  await app.type("ai-maxTokens", "0");
  expect(app.value("ai-maxTokens")).toBe("20480");
  expect(app.texts()).toContain("idle");
  await app.keyboard.press("escape");
  expect(app.shows("ai-model-dialog")).toBe(false);
  await app.press("ai-adjust-mock");
  expect(app.value("ai-maxTokens")).toBe("2048");
  app.onDialog((d) => d.buttons[1]);
  await app.press("ai-remove-model");
  expect(app.shows("ai-catalog-mock")).toBe(false);
  expect(app.texts()).toContain("retained");
});

test("AI settings keep invalid inline edits on cancelled navigation and discard on confirmation", async () => {
  const app = await fixture();
  await app.press("ai-select-existing");
  const url = app.value("ai-url");
  await app.type("ai-url", "?token=invalid");
  await app.type("ai-key", "unsaved-secret");
  expect(app.shows("ai-provider-dialog")).toBe(false);
  expect(app.texts()).toContain("idle");
  await app.press("ai-select-local");
  expect(app.dialogs().length).toBe(1);
  expect(app.value("ai-url")).toContain("?token=invalid");
  app.onDialog((dialog) => dialog.buttons[1]);
  await app.press("ai-select-local");
  expect(app.value("ai-name")).toBe("Local fixture");
  await app.press("ai-select-existing");
  expect(app.value("ai-url")).toBe(url);
  expect(app.value("ai-key")).toBe("");
});

test("AI settings preserve failed autosaves until the user discards the edit", async () => {
  const app = await fixture();
  await app.press("fixture-fail-save");
  await app.type("ai-name", " revised");
  await app.waitFor("text:write failed");
  await app.press("ai-select-local");
  expect(app.value("ai-name")).toBe("Existing revised");
  app.onDialog((dialog) => dialog.buttons[1]);
  await app.press("ai-select-local");
  expect(app.value("ai-name")).toBe("Local fixture");
  await app.press("ai-select-existing");
  expect(app.value("ai-name")).toBe("Existing");
});

test("AI settings discard a declined destination without copying it or clearing the key", async () => {
  const app = await fixture();
  const url = app.value("ai-url");
  await app.type("ai-url", "/alternate");
  await app.press("ai-copy-provider");
  expect(app.dialogs().length).toBe(1);
  expect(app.texts()).toContain("idle");
  app.onDialog((dialog) => dialog.buttons[1]);
  await app.press("ai-select-local");
  await app.press("ai-select-existing");
  expect(app.value("ai-url")).toBe(url);
  expect(app.shows("ai-key-clear")).toBe(true);
});

test("AI settings autosave names and flush switches before changing providers", async () => {
  const app = await fixture();
  await app.type("ai-name", " revised");
  await app.waitFor("text:retained");
  await app.press("ai-catalog-mock");
  await app.press("ai-provider-enabled");
  await app.press("ai-select-local");
  await app.press("ai-select-existing");
  expect(app.dialogs().length).toBe(0);
  expect(app.value("ai-name")).toBe("Existing revised");
  expect(app.accessibility("ai-catalog-mock")?.checked).toBe("false");
  expect(app.accessibility("ai-provider-enabled")?.checked).toBe("false");
});

test("AI settings require confirmation to delete a provider and keep presets available", async () => {
  const app = await fixture();
  await app.press("ai-delete-provider");
  expect(app.value("ai-name")).toBe("Existing");
  app.onDialog((dialog) => dialog.buttons[1]);
  await app.press("ai-delete-provider");
  expect(app.shows("ai-select-existing")).toBe(false);
  await app.press("ai-select-local");
  await app.press("ai-delete-provider");
  expect(app.value("ai-name")).toBe("OpenAI");
  expect(app.accessibility("ai-provider-enabled")?.checked).toBe("false");
});

test("AI settings identify all stored credential types after endpoint edits", () => {
  const local = newProvider("Ollama", "Local");
  for (const saved of [
    { ...local, hasApiKey: true },
    { ...local, headers: ["X-Tenant"] },
    { ...local, proxy: { ...local.proxy, hasPassword: true } },
  ]) {
    const d = { provider: local, saved, secret: {} };
    expect(needsCredentials(d, true)).toBe(true);
    expect(needsCredentials(d, false)).toBe(true);
  }
  for (const secret of [
    { apiKey: "test" },
    { proxyPassword: "test" },
    { headers: { "X-Token": "test" } },
  ]) {
    expect(needsCredentials({ provider: local, secret }, true)).toBe(true);
  }
  expect(needsCredentials({ provider: local, secret: {} }, true)).toBe(false);
  const switched = {
    saved: { ...local, auth: "bearer" as const },
    provider: local,
    secret: {},
  };
  expect(needsCredentials(switched, true)).toBe(true);
  expect(needsCredentials(switched, false)).toBe(false);
});

test("AI usage keeps selected trends across 7 and 30 day windows", async () => {
  const app = await fixture();
  await app.press("ai-section-usage");
  await app.press("ai-period-last7");
  const metric = (key: string) => app.accessibility(`ai-usage-${key}`)!.label!;
  expect(app.texts().join(" ")).toContain("03/01 – 03/07");
  expect(metric("messages")).toContain(" 5");
  const cache = metric("cacheTokens").split(" ")[0];
  expect(metric("plot")).toContain(cache);
  await app.press("ai-usage-cacheTokens");
  await app.press("ai-period-last30");
  expect(app.texts().join(" ")).toContain("02/06 – 03/07");
  expect(metric("plot")).not.toContain(cache);
  expect(metric("messages")).toContain(" 9");
  expect(metric("inputTokens")).toContain(" 900");
  expect(metric("outputTokens")).toContain(" 200");
  expect(metric("cacheTokens")).toContain(" 150");
  await app.press("ai-usage-messages");
  await app.press("ai-usage-inputTokens");
  expect(app.enabled("ai-usage-outputTokens")).toBe(false);
});

test("AI usage separates models and missing costs and resets only after confirmation", async () => {
  const app = await fixture(1080);
  await app.press("ai-section-usage");
  await app.press("ai-period-month");
  await app.scroll("ai-usage-scroll", 500);
  const cell = (key: string, row = 0) => app.texts(`ai-usage-${key}-${row}`)[0];
  expect(app.texts("ai-usage-model-0").join("")).toBe("mockExisting");
  expect(app.texts("ai-usage-model-1").join("")).toContain("Local fixture");
  expect(cell("requests")).toBe("5");
  expect(cell("requests", 1)).toBe("2");
  expect(cell("estimate")).toBe("$0.000000");
  expect(["Unknown", "未知"]).toContain(cell("estimate", 1));
  expect(cell("inputTokens")).toBe("320");
  expect(cell("outputTokens")).toBe("64");
  expect(cell("cachedTokens")).toBe("48");
  expect(cell("cacheWriteTokens")).toBe("12");
  expect(cell("reasoningTokens")).toBe("0");
  await app.scroll("ai-usage-scroll", -500);
  await app.press("ai-period-last7");
  await app.scroll("ai-usage-scroll", 500);
  expect(cell("estimate")).toBe("$0.070000");
  expect(app.shows("ai-usage-requests-1")).toBe(false);
  await app.press("ai-reset");
  expect(app.shows("ai-usage-table")).toBe(true);
  app.onDialog((dialog) => dialog.buttons[1]);
  await app.press("ai-reset");
  expect(app.shows("ai-usage-table")).toBe(false);
  expect(app.shows("ai-usage-plot")).toBe(false);
  expect(app.enabled("ai-reset")).toBe(false);
});

test("AI settings clear pending keys on lock and keep keyless operations available", async () => {
  const app = await fixture();
  await app.type("ai-key", "synthetic-replacement");
  await app.press("fixture-lock");
  await app.waitFor("ai-settings-unlock");
  expect(app.value("ai-key")).toBe("");
  expect(app.enabled("ai-test-mock")).toBe(false);
  expect(app.enabled("ai-summary-fetch")).toBe(false);
  expect(app.enabled("ai-provider-enabled")).toBe(false);
  expect(app.enabled("ai-catalog-mock")).toBe(false);
  expect(app.texts()).toContain("idle");
  app.onDialog((dialog) => dialog.buttons[1]);
  await app.press("ai-select-local");
  await app.press("ai-test-local-model");
  expect(app.texts()).toContain("tested local-model");
  await app.press("ai-summary-fetch");
  expect(app.texts()).toContain("discovered");
  await app.press("ai-settings-unlock");
  expect(app.texts()).toContain("unlock requested");
});

test("AI settings require target confirmation and never restore a previous key", async () => {
  const app = await fixture();
  await app.type("ai-url", "/alternate");
  await app.press("ai-test-mock");
  expect(app.dialogs().length).toBe(1);
  expect(app.texts()).toContain("idle");
  app.onDialog((dialog) => dialog.buttons[1]);
  await app.submit("ai-url");
  await app.waitFor("text:cleared");
  await app.press("ai-select-local");
  await app.press("ai-select-existing");
  expect(app.shows("ai-key-clear")).toBe(false);
  await app.type("ai-key", "synthetic-replacement");
  await app.press("ai-select-local");
  expect(app.texts()).toContain("replaced");
  await app.press("ai-select-existing");
  expect(app.value("ai-key")).toBe("");
  await app.press("ai-key-clear");
  await app.waitFor("text:cleared");
  expect(app.shows("ai-key-clear")).toBe(false);
});

test("AI settings merge partial metadata without changing manual limits, cleared prices or effort", () => {
  const legacy = {
    ...newModel("m"),
    enabled: false,
    inputPrice: 0,
    maxTokens: 3500,
    vision: "yes" as const,
  };
  const filled = fillModel(legacy, {
    id: "m",
    inputPrice: 3,
    cachedPrice: 1,
    contextWindow: 1024,
    vision: "no",
    tools: "yes",
  });
  expect(filled.enabled).toBe(false);
  expect(filled.inputPrice).toBe(0);
  expect(filled.cachedPrice).toBe(1);
  expect(filled.vision).toBe("yes");
  expect(filled.tools).toBe("yes");
  expect(filled.contextWindow).toBe(legacy.contextWindow);
  const edited = editModelFields(filled, {
    cachedPrice: undefined,
    tools: "auto",
    supportedEfforts: ["high"],
  });
  const again = fillModel(edited, {
    id: "m",
    cachedPrice: 9,
    tools: "no",
    supportedEfforts: ["low"],
    contextWindow: 128000,
    maxTokens: 4096,
  });
  expect(again.cachedPrice).toBe(undefined);
  expect(again.tools).toBe("auto");
  expect(again.supportedEfforts).toEqual(["high"]);
  expect(again.contextWindow).toBe(128000);
  expect(again.maxTokens).toBe(3500);
  const small = fillModel(newModel("s"), { id: "s", contextWindow: 1024 });
  expect(small.maxTokens).toBe(1024);
  expect(fillModel(small, { id: "s", maxTokens: 20000 }).contextWindow).toBe(
    20000,
  );
});

test("AI settings autosave refreshed metadata without replacing manual prices", async () => {
  const app = await fixture();
  await app.press("ai-summary-fetch");
  await app.press("ai-catalog-model-a");
  await app.press("ai-adjust-model-a");
  expect(app.value("ai-input")).toBe("0.2");
  expect(app.value("ai-output")).toBe("1.2");
  expect(app.value("ai-cached")).toBe("0");
  await app.type("ai-input", "5");
  await app.press("ai-model-dialog-close");
  await app.press("ai-summary-fetch");
  await app.waitFor("text:retained");
  await app.press("ai-select-local");
  await app.press("ai-select-existing");
  await app.press("ai-adjust-model-a");
  expect(app.value("ai-input")).toBe("0.25");
  expect(app.value("ai-output")).toBe("2.4");
});

test("AI settings populate a typed model ID and drop its rates when the ID changes", async () => {
  const app = await fixture();
  await app.press("ai-summary-fetch");
  await app.press("ai-summary-add-model");
  await app.type("ai-model-id", "model-a");
  expect(app.value("ai-input")).toBe("0.2");
  await app.type("ai-model-id", "-private");
  expect(app.value("ai-input")).toBe("");
  expect(app.value("ai-contextWindow")).toBe("8192");
});

test("AI settings apply model switches only to filtered rows and keep saved credentials", async () => {
  const app = await fixture();
  await app.press("ai-select-existing");
  await app.press("ai-summary-fetch");
  await app.type("ai-catalog-search", "model-");
  expect(app.shows("ai-catalog-mock")).toBe(false);
  await app.press("ai-model-all");
  await app.waitFor("ai-adjust-model-a");
  expect(app.shows("ai-adjust-model-b")).toBe(true);
  expect(app.texts()).toContain("retained");
  await app.press("ai-model-invert");
  expect(app.enabled("ai-default-model-a")).toBe(false);
  await app.press("ai-catalog-model-b");
  await app.press("ai-default-model-b");
  await app.press("ai-select-local");
  await app.press("ai-select-existing");
  expect(app.enabled("ai-default-mock")).toBe(true);
  expect(app.enabled("ai-default-model-a")).toBe(false);
  expect(app.enabled("ai-default-model-b")).toBe(true);
});

test("AI settings enable a keyless built-in while locked and fetch models inline", async () => {
  const app = await fixture();
  await app.press("fixture-lock");
  await app.type("ai-provider-search", "LM Studio");
  await app.press("ai-select-preset-LM Studio");
  expect(app.shows("ai-key")).toBe(false);
  expect(app.value("ai-url")).toBe("http://127.0.0.1:1234/v1");
  await app.press("ai-provider-enabled");
  await app.waitFor("ai-copy-provider");
  await app.press("ai-summary-fetch");
  await app.waitFor("ai-catalog-model-a");
  await app.press("ai-catalog-model-a");
  expect(app.enabled("ai-default-model-a")).toBe(true);
});

test("AI settings select a new custom provider and fetch its models from the list", async () => {
  const app = await fixture();
  await app.type("ai-provider-search", "Existing");
  await app.press("ai-add-provider");
  await app.type("ai-name", "Example");
  await app.type("ai-url", "https://example.org/v1");
  await app.type("ai-key", "example-key");
  await app.press("ai-provider-back");
  expect(app.shows("ai-provider-dialog")).toBe(false);
  expect(app.value("ai-provider-search")).toBe("");
  expect(app.texts("ai-provider-list")[0]).toContain("Example");
  expect(app.value("ai-name")).toBe("Example");
  expect(app.shows("ai-key-clear")).toBe(true);
  expect(app.texts()).toContain("replaced");
  await app.press("ai-summary-fetch");
  await app.waitFor("ai-catalog-model-a");
  expect(app.enabled("ai-test-model-a")).toBe(true);
});

test("AI settings test exactly the clicked catalog model without enabling it", async () => {
  const app = await fixture();
  await app.press("ai-summary-fetch");
  await app.press("ai-test-model-b");
  expect(app.texts()).toContain("tested model-b");
  expect(app.shows("ai-adjust-model-b")).toBe(false);
  expect(app.accessibility("ai-catalog-model-b")?.checked).toBe("false");
  await app.press("ai-test-mock");
  expect(app.texts()).toContain("tested mock");
  expect(app.accessibility("ai-test-model-b")?.label).toContain("7 ms");
  await app.press("fixture-lock-on-test");
  await app.press("ai-test-model-a");
  await app.waitFor("ai-settings-unlock");
  expect(app.enabled("ai-test-mock")).toBe(false);
});

test("AI settings replace only the retested row's latency on failure", async () => {
  const app = await fixture();
  await app.press("ai-summary-fetch");
  await app.press("ai-test-mock");
  await app.press("ai-test-model-b");
  await app.press("fixture-offline");
  await app.press("ai-test-model-b");
  expect(
    app
      .texts()
      .some((s) => /^(Latency test failed|测速失败) \(ERR_OFFLINE\)$/.test(s)),
  ).toBe(true);
  expect(app.texts().filter((s) => s.includes("ERR_OFFLINE"))).toHaveLength(1);
  expect(app.accessibility("ai-test-mock")?.label).toContain("132 ms");
  await app.type("ai-url", "/new");
  expect(app.accessibility("ai-test-mock")?.label).not.toContain("132 ms");
});

test("AI settings restore a provider's catalog offline and keep it on failed refresh", async () => {
  const app = await fixture();
  await app.press("ai-summary-fetch");
  await app.waitFor("ai-catalog-model-a");
  await app.press("fixture-offline");
  await app.press("ai-select-local");
  expect(app.shows("ai-catalog-model-a")).toBe(false);
  await app.press("ai-select-existing");
  await app.waitFor("ai-catalog-model-a");
  await app.press("ai-summary-fetch");
  expect(app.shows("ai-catalog-model-a")).toBe(true);
  await app.press("ai-catalog-model-a");
  await app.press("ai-adjust-model-a");
  expect(app.value("ai-input")).toBe("0.2");
  expect(app.value("ai-contextWindow")).toBe("128000");
  await app.press("ai-model-dialog-close");
  await app.type("ai-key", "replacement");
  expect(app.shows("ai-catalog-model-b")).toBe(false);
  expect(app.shows("ai-catalog-model-a")).toBe(true);
});

test("AI settings save prompt templates independently", async () => {
  const app = await fixture();
  await app.press("ai-section-preferences");
  await app.press("ai-options-templates");
  await app.press("ai-add-template");
  await app.type("ai-template-name-0", "fixture");
  await app.type("ai-template-body-0", "example");
  await app.press("ai-save-preferences");
  await app.press("ai-section-usage");
  await app.press("ai-section-preferences");
  await app.press("ai-options-templates");
  expect(app.value("ai-template-name-0")).toBe("fixture");
  expect(app.value("ai-template-body-0")).toBe("example");
});

test("AI settings never import a picked file before confirmation", async () => {
  const app = await fixture();
  // NSH 0.9 only intercepts the platform picker on the headless driver.
  let supportsOnPick = true;
  try {
    app.picks();
  } catch (error) {
    if ((error as { code?: string }).code !== "ERR_NSH_TEST_UNSUPPORTED")
      throw error;
    supportsOnPick = false;
  }
  if (supportsOnPick) {
    app.onPick(() => [
      {
        name: "settings.json",
        data: new TextEncoder().encode('{"version":1,"providers":[]}'),
      },
    ]);
    await app.press("fixture-on-pick");
  }
  await app.press("ai-section-transfer");
  await app.press("ai-import");
  await app.waitUntil(() => app.enabled("ai-import"));
  expect(app.dialogs().length).toBe(1);
  expect(app.texts()).toContain("idle");
  app.onDialog((d) => d.buttons[1]);
  await app.press("ai-import");
  await app.waitFor("imported");
  expect(app.dialogs().length).toBe(2);
  if (supportsOnPick) expect(app.picks().length).toBe(2);
  expect(app.texts()).toContain("imported");
});
