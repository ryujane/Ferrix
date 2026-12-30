import { expect, open, test } from "nsh/test";
import { defaultAiPreferences } from "../../data/ai/contract";
import {
  duplicateProvider,
  editProvider,
  needsCredentials,
  newModel,
  newProvider,
  preferencesIssue,
  providerInput,
  providerIssue,
  sameTarget,
  validHeader,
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
    expect(providerIssue(next)).toBeTruthy();
  }
  expect(providerInput({ ...d, secret: {} }).secret).toEqual({});
  expect(providerInput({ ...d, secret: { apiKey: "" } }).secret?.apiKey).toBe(
    "",
  );
});

test("AI settings validate local presets, hidden header values and numeric limits", () => {
  for (const key of ["Ollama", "LM Studio"] as const) {
    const provider = newProvider(key, key);
    expect(provider.auth).toBe("none");
    expect(provider.proxy.kind).toBe("direct");
    const d = { provider, secret: {} };
    expect(providerIssue(d)).toBe("");
    for (const baseUrl of [
      "http://example.test/v1",
      "https://user:pass@example.test/v1",
      "https://example.test/v1#bad",
    ]) {
      expect(providerIssue(editProvider(d, { baseUrl }))).toBe("invalidUrl");
    }
    expect(providerIssue(editProvider(d, { headers: ["X-Tenant"] }))).toBe(
      "missingHeader",
    );
    expect(providerIssue(editProvider(d, { timeoutMs: NaN }))).toBe(
      "invalidTimeout",
    );
    expect(
      providerIssue(
        editProvider(d, { models: [{ ...newModel("m"), topP: 1.2 }] }),
      ),
    ).toBe("invalidModel");
    expect(
      providerIssue(
        editProvider(d, { baseUrl: "https://example.test?key=bad" }),
      ),
    ).toBe("invalidUrl");
  }
  for (const key of [
    "Authorization",
    "X-API-Key",
    "Proxy-Authorization",
    "x-tenant",
    "constructor",
    "Bad\nHeader",
  ])
    expect(validHeader(key, ["X-Tenant"])).toBe(false);
  expect(preferencesIssue(defaultAiPreferences)).toBe("");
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

const fixture = () =>
  open("./ai-settings.fixture.tsx", {
    platform: "macos",
    width: 720,
    height: 880,
    locale: "en",
  });

test("AI settings duplicate the saved endpoint after discarding a modified URL", async () => {
  const app = await fixture();
  const savedUrl = app.value("ai-url");
  await app.type("ai-url", "/tenant-qaX731/v1");
  await app.type("ai-name", "-unsaved");
  await app.type("ai-key", "qaX731");
  expect(app.value("ai-url")).toContain("qaX731");
  app.onDialog((dialog) => dialog.buttons[1]);
  await app.press("ai-copy-provider");
  expect(app.dialogs().length).toBe(1);
  expect(app.value("ai-url")).toBe(savedUrl);
  expect(app.value("ai-name")).not.toContain("unsaved");
  expect(app.accessibility("ai-copy-provider")?.disabled).toBe(true);
  await app.press("ai-save-provider");
  expect(app.texts()).toContain("retained");
  expect(app.value("ai-url")).toBe(savedUrl);
  expect(app.accessibility("ai-copy-provider")?.disabled).toBe(false);
});

test("AI settings disable duplication of a new provider until it is saved", async () => {
  const app = await fixture();
  await app.press("ai-add-provider");
  expect(app.accessibility("ai-copy-provider")?.disabled).toBe(true);
  await app.press("ai-save-provider");
  expect(app.accessibility("ai-copy-provider")?.disabled).toBe(false);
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

test("AI settings keep metadata and keyless operations available while locked", async () => {
  const app = await fixture();
  await app.press("fixture-lock");
  expect(app.texts()).toContain("Existing");
  expect(app.accessibility("ai-test")?.disabled).toBe(true);
  expect(app.accessibility("ai-save-provider")?.disabled).toBe(true);
  await app.press("ai-provider-tab-models");
  expect(app.accessibility("ai-discover")?.disabled).toBe(true);
  expect(app.texts()).toContain("idle");
  await app.press("ai-provider-local");
  await app.press("ai-test");
  expect(app.texts()).toContain("tested local-model");
  await app.press("ai-provider-tab-models");
  await app.press("ai-discover");
  expect(app.texts()).toContain("discovered");
  await app.press("ai-save-provider");
  expect(app.texts()).toContain("retained");
  await app.press("ai-section-usage");
  expect(app.texts().some((s) => s.endsWith("$0.000000"))).toBe(true);
  await app.press("ai-settings-unlock");
  expect(app.texts()).toContain("unlock requested");
});

test("panel unlock preserves cancelled edits and unregisters on leaving AI settings", async () => {
  const app = await fixture();
  await app.press("fixture-lock");
  await app.type("ai-name", "-draft");
  await app.press("fixture-panel-unlock");
  expect(app.dialogs().length).toBe(1);
  expect(app.value("ai-name")).toBe("Existing-draft");
  expect(app.texts()).toContain("idle");
  app.onDialog((dialog) => dialog.buttons[1]);
  await app.press("fixture-panel-unlock");
  expect(app.dialogs().length).toBe(2);
  expect(app.texts()).toContain("credentials");
  expect(app.shows("ai-settings")).toBe(false);
  await app.press("fixture-panel-unlock");
  expect(app.texts()).toContain("unregistered");
});

test("locking discards a replacement key before returning to provider setup", async () => {
  const app = await fixture();
  await app.type("ai-key", "synthetic-replacement");
  await app.press("fixture-lock");
  app.onDialog((dialog) => dialog.buttons[1]);
  await app.press("ai-settings-unlock");
  expect(app.dialogs().length).toBe(1);
  await app.press("ai-save-provider");
  expect(app.texts()).toContain("retained");
});

test("AI settings require explicit target confirmation and never restore an edited secret", async () => {
  const app = await fixture();
  expect(app.texts()).toContain("idle");
  await app.type("ai-key", "synthetic-key");
  await app.type("ai-url", "/alternate");
  await app.press("ai-save-provider");
  expect(app.dialogs().length).toBe(1);
  expect(app.texts()).toContain("idle");
  app.onDialog((dialog) => dialog.buttons[1]);
  await app.press("ai-save-provider");
  expect(app.texts()).toContain("cleared");
  await app.type("ai-key", "synthetic-replacement");
  await app.press("ai-save-provider");
  expect(app.texts()).toContain("replaced");
  await app.press("ai-save-provider");
  expect(app.texts()).toContain("retained");
  await app.press("ai-key-clear");
  await app.press("ai-save-provider");
  expect(app.texts()).toContain("cleared");
});

test("AI settings discover only on request, add the chosen model, and save templates independently", async () => {
  const app = await fixture();
  await app.press("ai-provider-tab-models");
  expect(app.texts()).toContain("idle");
  await app.press("ai-discover");
  expect(app.texts()).toContain("discovered");
  await app.type("ai-model-id", "model-b");
  await app.press("ai-model-model-b");
  await app.press("ai-test");
  expect(app.texts()).toContain("tested model-b");
  await app.press("ai-save-provider");
  await app.press("ai-section-preferences");
  await app.press("ai-options-templates");
  await app.press("ai-add-template");
  await app.type("ai-template-name-0", "fixture");
  await app.type("ai-template-body-0", "example");
  await app.press("ai-save-preferences");
  expect(app.texts()).toContain("templates 1");
  await app.press("ai-section-usage");
  expect(app.texts().some((s) => s.endsWith("$0.000000"))).toBe(true);
  expect(
    app.texts().some((s) => s === "Input Unknown" || s === "输入 未知"),
  ).toBe(true);
  await app.press("ai-reset");
  expect(app.texts()).toContain("templates 1");
  app.onDialog((d) => d.buttons[1]);
  await app.press("ai-reset");
  expect(app.texts()).toContain("reset");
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
