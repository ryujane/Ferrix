import {
  modelFields,
  type ModelField,
  type DiscoveredModel,
} from "../../data/ai/contract";
import type {
  AiModel,
  AiPreferences,
  AiProvider,
  AiProviderInput,
  AiSecret,
} from "../../data/ai/contract";
import { type Preset, presets } from "../../data/ai/provider-presets";

export function newProvider(key: Preset, name: string): AiProvider {
  const local = key === "Ollama" || key === "LM Studio";
  return {
    id: crypto.randomUUID(),
    name,
    baseUrl: presets[key],
    fullUrl: false,
    protocol: key === "Anthropic" ? "anthropic" : "openai",
    auth: local ? "none" : key === "Anthropic" ? "x-api-key" : "bearer",
    proxy: {
      kind: local ? "direct" : "system",
      host: "",
      port: 0,
      username: "",
      hasPassword: false,
    },
    hasApiKey: false,
    enabled: true,
    models: [],
    headers: [],
    stream: true,
    timeoutMs: 60000,
  };
}

export function newModel(id: string): AiModel {
  return {
    id,
    name: id,
    enabled: true,
    vision: "auto",
    tools: "auto",
    reasoning: "auto",
    contextWindow: 8192,
    maxTokens: 2048,
  };
}

// Older saves predate field tracking. Keep every non-default value, including zero prices.
function manualFields(model: AiModel): ModelField[] {
  if (model.manualFields) return model.manualFields;
  const defaults = newModel(model.id);
  return modelFields.filter((key) => model[key] !== defaults[key]);
}

export function editModelFields(
  model: AiModel,
  change: Partial<AiModel>,
): AiModel {
  const manual = manualFields(model);
  const edited = modelFields.filter(
    (key) => key in change && !manual.includes(key),
  );
  return {
    ...model,
    ...change,
    manualFields: edited.length ? [...manual, ...edited] : manual,
  };
}

export function fillModel(model: AiModel, info: DiscoveredModel): AiModel {
  if (!modelFields.some((key) => info[key] !== undefined)) return model;
  const manual = manualFields(model);
  const next: AiModel = { ...model, manualFields: manual };
  function fill<K extends ModelField>(key: K, value: AiModel[K] | undefined) {
    if (value !== undefined && !manual.includes(key)) next[key] = value;
  }
  for (const key of modelFields) fill(key, info[key]);
  // Imported limits cannot invalidate an explicit output budget or context override.
  if (next.maxTokens > next.contextWindow) {
    if (manual.includes("maxTokens")) next.contextWindow = model.contextWindow;
    else if (!info.contextWindow && !manual.includes("contextWindow"))
      next.contextWindow = next.maxTokens;
    else next.maxTokens = next.contextWindow;
  }
  if (model.thinkingBudget != null && next.maxTokens <= model.thinkingBudget) {
    next.contextWindow = model.contextWindow;
    next.maxTokens = model.maxTokens;
  }
  if (
    next.reasoning === "no" &&
    (model.thinkingBudget != null ||
      (model.reasoningEffort && model.reasoningEffort !== "none"))
  )
    next.reasoning = model.reasoning;
  if (
    next.supportedEfforts &&
    model.reasoningEffort &&
    model.reasoningEffort !== "none" &&
    !next.supportedEfforts.includes(model.reasoningEffort)
  )
    next.supportedEfforts = model.supportedEfforts;
  if (
    next.supportedEfforts &&
    next.supportedEfforts.length === model.supportedEfforts?.length &&
    next.supportedEfforts.every(
      (level, i) => level === model.supportedEfforts?.[i],
    )
  )
    next.supportedEfforts = model.supportedEfforts;
  return modelFields.some((key) => next[key] !== model[key]) ? next : model;
}

// Never clone a provider input, a vault reference or the proxy credentials.
export function duplicateProvider(p: AiProvider, name: string): AiProvider {
  return {
    ...newProvider("custom", name),
    protocol: p.protocol,
    baseUrl: p.baseUrl,
    fullUrl: p.fullUrl,
    auth: p.auth,
    timeoutMs: p.timeoutMs,
    stream: p.stream,
    enabled: false,
    proxy: {
      kind: p.proxy.kind,
      host: p.proxy.host,
      port: p.proxy.port,
      username: "",
      hasPassword: false,
    },
    models: p.models.map((m) => ({ ...m })),
  };
}

export function sameTarget(a: AiProvider, b: AiProvider) {
  return (
    a.id === b.id &&
    a.protocol === b.protocol &&
    a.baseUrl === b.baseUrl &&
    a.fullUrl === b.fullUrl &&
    a.auth === b.auth &&
    a.proxy.kind === b.proxy.kind &&
    a.proxy.host === b.proxy.host &&
    a.proxy.port === b.proxy.port &&
    a.proxy.username === b.proxy.username
  );
}

export interface ProviderDraft {
  saved?: AiProvider;
  provider: AiProvider;
  secret: AiSecret;
}

// Existing vault material is still required when editing or clearing it.
// The native store remains authoritative for the saved reference.
export function needsCredentials(d: ProviderDraft, request: boolean) {
  const needsVault = (p: AiProvider) =>
    p.hasApiKey ||
    p.proxy.hasPassword ||
    p.headers.length > 0 ||
    (request && p.auth !== "none");
  return !!(
    (d.saved && needsVault(d.saved)) ||
    needsVault(d.provider) ||
    d.secret.apiKey ||
    d.secret.proxyPassword ||
    Object.values(d.secret.headers ?? {}).some(Boolean)
  );
}

export function editProvider(
  d: ProviderDraft,
  patch: Partial<AiProvider>,
): ProviderDraft {
  const provider = { ...d.provider, ...patch };
  if (sameTarget(provider, d.provider)) return { ...d, provider };
  // A replacement typed for an earlier destination must not travel to the next one.
  return { ...d, provider, secret: {} };
}

export function providerInput({
  saved,
  provider,
  secret,
}: ProviderDraft): AiProviderInput {
  const changed = saved && !sameTarget(saved, provider);
  const headers: Record<string, string> = Object.create(null);
  for (const key of provider.headers) {
    const value = secret.headers?.[key];
    if (value !== undefined || changed) headers[key] = value ?? "";
  }
  return {
    provider,
    secret: {
      apiKey: secret.apiKey ?? (changed ? "" : undefined),
      proxyPassword: secret.proxyPassword ?? (changed ? "" : undefined),
      headers: Object.keys(headers).length ? headers : undefined,
    },
  };
}

const integer = (n: number, min = 1, max = 4294967295) =>
  Number.isInteger(n) && n >= min && n <= max;
const decimal = (n: number | undefined, max = Number.MAX_VALUE) =>
  n == null || (n >= 0 && n <= max);

function validEndpoint(value: string) {
  if (!/^https?:\/\/[^\s@?#\\]+$/i.test(value)) return false;
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" ||
      url.hostname === "localhost" ||
      url.hostname === "[::1]" ||
      /^127\.\d+\.\d+\.\d+$/.test(url.hostname)
    );
  } catch {
    return false;
  }
}

export function validModel(m: AiModel, anthropic: boolean) {
  return (
    !!m.id.trim() &&
    !!m.name.trim() &&
    integer(m.contextWindow) &&
    integer(m.maxTokens) &&
    m.maxTokens <= m.contextWindow &&
    decimal(m.temperature, anthropic ? 1 : 2) &&
    decimal(m.topP, 1) &&
    (m.thinkingBudget == null || integer(m.thinkingBudget, 0)) &&
    [m.inputPrice, m.outputPrice, m.cachedPrice, m.cacheWritePrice].every((n) =>
      decimal(n),
    )
  );
}

export function providerIssue(d: ProviderDraft) {
  const { provider: p, secret } = d;
  if (!validEndpoint(p.baseUrl)) return "invalidUrl";
  if (
    ["http", "socks5"].includes(p.proxy.kind) &&
    (!p.proxy.host.trim() ||
      /[\s@/?#\\]/.test(p.proxy.host) ||
      !integer(p.proxy.port, 1, 65535))
  )
    return "invalidProxy";
  if (!p.name.trim()) return "missingName";
  if (!integer(p.timeoutMs, 1000, 600000)) return "invalidTimeout";
  // Saved headers are retained or explicitly cleared by providerInput on a new target.
  if (
    p.headers.some(
      (k) => secret.headers?.[k] === undefined && !d.saved?.headers.includes(k),
    )
  )
    return "missingHeader";
  if (p.models.some((m) => !validModel(m, p.protocol === "anthropic")))
    return "invalidModel";
  return "";
}

export function preferencesIssue(p: AiPreferences) {
  if (!integer(p.historyDays, 0, 36500)) return "invalidDays";
  if (!Object.values(p.budget).every((n) => integer(n))) return "invalidBudget";
  if (
    p.templates.some((t) => !t.name.trim() || !t.content.trim()) ||
    new Set(p.templates.map((t) => t.name.trim().toLowerCase())).size !==
      p.templates.length
  )
    return "invalidTemplate";
  return "";
}
