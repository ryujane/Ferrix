import type {
  AiModel,
  AiParameters,
  AiPreferences,
  AiProvider,
  AiProviderInput,
  AiSecret,
} from "../../data/ai/contract";

export const presets = {
  OpenAI: "https://api.openai.com/v1",
  Anthropic: "https://api.anthropic.com/v1",
  DeepSeek: "https://api.deepseek.com/v1",
  Gemini: "https://generativelanguage.googleapis.com/v1beta/openai",
  OpenRouter: "https://openrouter.ai/api/v1",
  siliconFlow: "https://api.siliconflow.cn/v1",
  bailian: "https://dashscope.aliyuncs.com/compatible-mode/v1",
  ark: "https://ark.cn-beijing.volces.com/api/v3",
  zhipu: "https://open.bigmodel.cn/api/paas/v4",
  Moonshot: "https://api.moonshot.cn/v1",
  Ollama: "http://127.0.0.1:11434/v1",
  "LM Studio": "http://127.0.0.1:1234/v1",
  custom: "",
};
export type Preset = keyof typeof presets;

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

export function validHeader(key: string, names: string[]) {
  return (
    /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(key) &&
    !/^(authorization|x-api-key|host|cookie|content-type|content-length|connection|transfer-encoding|upgrade|proxy-.*)$/i.test(
      key,
    ) &&
    !(key in Object.prototype) &&
    !names.some((name) => name.toLowerCase() === key.toLowerCase())
  );
}

const integer = (n: number, min = 1, max = 4294967295) =>
  Number.isInteger(n) && n >= min && n <= max;
const decimal = (n: number | undefined, max = Number.MAX_VALUE) =>
  n == null || (n >= 0 && n <= max);

export function validParameters(p: AiParameters, anthropic = false) {
  return (
    decimal(p.temperature, anthropic ? 1 : 2) &&
    decimal(p.topP, 1) &&
    (p.thinkingBudget == null || integer(p.thinkingBudget, 0)) &&
    (p.maxTokens == null || integer(p.maxTokens))
  );
}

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
  const retain = d.saved && sameTarget(d.saved, p);
  if (
    p.headers.some(
      (k) =>
        secret.headers?.[k] === undefined &&
        !(retain && d.saved?.headers.includes(k)),
    )
  )
    return "missingHeader";
  if (
    p.models.some(
      (m) =>
        !m.id.trim() ||
        !m.name.trim() ||
        !integer(m.contextWindow) ||
        !integer(m.maxTokens) ||
        m.maxTokens > m.contextWindow ||
        !validParameters(m, p.protocol === "anthropic") ||
        ![m.inputPrice, m.outputPrice, m.cachedPrice].every((n) => decimal(n)),
    )
  )
    return "invalidModel";
  return "";
}

export function preferencesIssue(p: AiPreferences) {
  if (!validParameters(p.parameters)) return "invalidParameters";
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
