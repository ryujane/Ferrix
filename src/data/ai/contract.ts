// JSON exchanged with src/native/ai/types.rs. Dates and durations are in ms.
export type AiMode = "ask" | "agent";
export type AiProtocol = "openai" | "responses" | "anthropic";
export type AiAuth = "bearer" | "x-api-key" | "none";
export type AiScope = "once" | "session" | "deny";

export type AiCapability = "auto" | "yes" | "no";

export interface AiParameters {
  stream?: boolean;
  thinkingBudget?: number;
  temperature?: number;
  topP?: number;
  maxTokens?: number;
  reasoningEffort?: string;
}

export const modelFields = [
  "contextWindow",
  "maxTokens",
  "inputPrice",
  "outputPrice",
  "cachedPrice",
  "cacheWritePrice",
  "vision",
  "tools",
  "reasoning",
  "imageOutput",
  "embedding",
  "supportedEfforts",
] as const;
export type ModelField = (typeof modelFields)[number];
export type DiscoveredModel = { id: string } & Partial<
  Pick<AiModel, ModelField>
>;

export interface AiModel extends AiParameters {
  id: string;
  name: string;
  enabled: boolean;
  vision: AiCapability;
  tools: AiCapability;
  reasoning: AiCapability;
  imageOutput?: boolean;
  embedding?: boolean;
  supportedEfforts?: string[];
  manualFields?: ModelField[];
  contextWindow: number;
  maxTokens: number;
  // Prices per million tokens. Omission means the price is unknown.
  inputPrice?: number;
  outputPrice?: number;
  cachedPrice?: number;
  cacheWritePrice?: number;
}

const standardEfforts = ["minimal", "low", "medium", "high", "xhigh", "max"];
const anthropicEfforts = ["low", "medium", "high", "max"];

export function effortLevels(anthropic: boolean, model?: AiModel) {
  if (model?.reasoning === "no") return [];
  const levels = anthropic ? anthropicEfforts : standardEfforts;
  const supported = model?.supportedEfforts;
  return supported?.length
    ? levels.filter((level) => supported.includes(level))
    : levels;
}

export interface AiProxy {
  kind: "system" | "direct" | "http" | "socks5";
  host: string;
  port: number;
  username: string;
  hasPassword: boolean;
}

export interface AiProvider {
  id: string;
  name: string;
  protocol: AiProtocol;
  baseUrl: string;
  fullUrl: boolean;
  auth: AiAuth;
  enabled: boolean;
  models: AiModel[];
  headers: string[];
  hasApiKey: boolean;
  proxy: AiProxy;
  timeoutMs: number;
  stream: boolean;
}

// Write only. Omit to retain, submit an empty string to remove a value.
export interface AiSecret {
  apiKey?: string;
  headers?: Record<string, string>;
  proxyPassword?: string;
}

export interface AiProviderInput {
  provider: AiProvider;
  secret?: AiSecret;
}

export interface AiTemplate {
  id: string;
  name: string;
  content: string;
}

export interface AiBudget {
  maxTools: number;
  maxBytes: number;
  scanCount: number;
  toolTimeoutMs: number;
  timeoutMs: number;
}

export interface AiPreferences {
  providerId: string;
  model: string;
  language: string;
  instructions: string;
  templates: AiTemplate[];
  autoTitle: boolean;
  autoCompact: boolean;
  historyDays: number;
  budget: AiBudget;
  redactFields: string[];
  redactKeys: string[];
}

// Initial UI values while storage loads. Keep in sync with AiPreferences::default.
export const defaultAiPreferences: AiPreferences = {
  providerId: "",
  model: "",
  language: "auto",
  instructions: "",
  templates: [],
  autoTitle: true,
  autoCompact: true,
  historyDays: 0,
  budget: {
    maxTools: 20,
    maxBytes: 32 * 1024,
    scanCount: 100,
    toolTimeoutMs: 10_000,
    timeoutMs: 180_000,
  },
  redactFields: [],
  redactKeys: [],
};

export interface AiUsage {
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
}

export interface AiStats {
  providerId: string;
  model: string;
  period: "today" | "last7" | "last30" | "month" | "total";
  requests: number;
  usage?: AiUsage;
  cost?: number;
}

export interface AiUsagePoint {
  period: AiStats["period"];
  bucket: string;
  daysAgo?: number;
  requests: number;
  messages: number;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheTokens: number | null;
}

// Metadata only. Live Redis handles and authority never survive a reload.
export interface AiTarget {
  id: string;
  connectionId: string;
  name: string;
  database: number;
  generation: string;
}

export interface AiAttachment {
  id: string;
  name: string;
  mimeType: string;
  kind: "image" | "text";
  data: string; // Raw base64 for images, plain text otherwise.
  size: number;
}

export interface AiContext {
  title: string;
  content: string;
  targetId?: string;
}

export interface AiTool {
  id: string;
  // UTF-16 offset in the reply when this call first appeared.
  contentOffset?: number;
  targetId: string;
  name: string;
  command: string;
  key?: string;
  status:
    | "pending"
    | "running"
    | "done"
    | "error"
    | "denied"
    | "unknown"
    | "cancelled";
  result?: string;
  before?: string;
  after?: string;
  truncated?: boolean;
  durationMs?: number;
  risk?: "read" | "write" | "unknown";
}

// UTF-16 string offsets and the number of calls already started at this point.
export interface AiReasoningPosition {
  contentOffset: number;
  reasoningOffset: number;
  toolCount: number;
}

export interface AiMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt: number;
  providerId?: string;
  providerName?: string;
  model?: string;
  modelName?: string;
  attachments?: AiAttachment[];
  context?: AiContext[];
  reasoning?: string;
  reasoningPositions?: AiReasoningPosition[];
  tools?: AiTool[];
  usage?: AiUsage;
  cost?: number;
  durationMs?: number;
  status?: "streaming" | "done" | "cancelled" | "error";
  error?: string;
}

export interface AiSession {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  pinned: boolean;
  temporary: boolean;
  providerId: string;
  model: string;
  mode: AiMode;
  targets: AiTarget[];
  messages: AiMessage[];
  draft: string;
  summary: string;
  summaryThrough: number;
  summaryProviders: string[];
  draftAttachments: AiAttachment[];
  instructions: string;
  parameters: AiParameters;
}

export interface AiSnapshot {
  providers: AiProvider[];
  preferences: AiPreferences;
  sessions: AiSession[];
  stats: AiStats[];
  usageTrend: AiUsagePoint[];
}

export interface AiRequest {
  sessionId: string;
  providerId: string;
  model: string;
  mode: AiMode;
  purpose: "chat" | "title" | "summary" | "command";
  command?: string[];
  temporary: boolean;
  targets: AiTarget[];
  connections?: {
    id: string;
    name: string;
    generation: string;
    cluster: boolean;
    database: number;
  }[];
  messages: AiMessage[];
  summary?: string;
  summaryProviders?: string[];
  instructions?: string;
  parameters?: AiParameters;
}

export interface AiTestResult {
  latencyMs: number;
  message: string;
}

// Each listener receives ordered events from one run. Prompts are single-use.
export type AiEvent =
  | { type: "delta" | "reasoning"; text: string }
  | { type: "usage"; usage: AiUsage; cost?: number }
  | { type: "tool"; tool: AiTool }
  | { type: "authorize"; requestId: string; targetId: string }
  | { type: "history"; requestId: string; providerId: string }
  | { type: "agentMode"; requestId: string; reason: string }
  | { type: "agentModeEnabled" }
  | { type: "bindTarget"; bindingId: string; target: AiTarget }
  | { type: "targetSwitched" }
  | { type: "approve"; requestId: string; tool: AiTool }
  | { type: "budget"; requestId: string; reason: string }
  | { type: "error"; code: string; message: string }
  | { type: "done" | "cancelled" };
