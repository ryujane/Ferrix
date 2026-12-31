import type {
  AiAttachment,
  AiEvent,
  AiMode,
  AiModel,
  AiParameters,
  AiPreferences,
  AiProvider,
  AiProviderInput,
  AiRequest,
  AiScope,
  AiSession,
  AiStats,
  AiTarget,
  AiTestResult,
  AiUsage,
  AiUsagePoint,
  DiscoveredModel,
} from "./contract";
import type { ConnectionHub } from "../connections/connection-state";
import type { CredentialConfiguration } from "../credential-settings";

export interface AiStateOptions {
  hub: Pick<ConnectionHub, "live" | "activeId">;
  credentials: Pick<CredentialConfiguration, "available" | "status">;
  language(): "zh" | "zh-CN" | "en";
  openPanel(): void;
}

export interface AiRun {
  purpose: AiRequest["purpose"];
  event?: Extract<AiEvent, { requestId: string }>;
}

export interface AiQueued {
  id: string;
  text: string;
  attachments: AiAttachment[];
}

// All getters are reactive. Session arguments default to the selected session.
export interface AiState {
  loading(): boolean;
  vaultLocked(): boolean;
  // Whether this provider (default: the selected one) needs an unlock.
  locked(provider?: AiProvider): boolean;
  error(): string;
  clearError(): void;
  running(): number;
  pending(): number;
  shutdown(): Promise<void>;

  providers(): AiProvider[];
  preferences(): AiPreferences;
  stats(): AiStats[];
  usageTrend(): AiUsagePoint[];
  cachedModels(id: string): Promise<DiscoveredModel[]>;
  saveProvider(
    input: AiProviderInput,
    catalog?: DiscoveredModel[],
  ): Promise<boolean>;
  deleteProvider(id: string): Promise<boolean>;
  savePreferences(preferences: AiPreferences): Promise<boolean>;
  testProvider(input: AiProviderInput, model: string): Promise<AiTestResult>;
  listModels(input: AiProviderInput): Promise<DiscoveredModel[]>;
  exportData(): Promise<string>;
  importData(json: string): Promise<boolean>;
  resetStats(): Promise<boolean>;
  clearHistory(): Promise<boolean>;

  sessions(query?: string): AiSession[];
  current(): AiSession | undefined;
  ensure(): AiSession;
  create(temporary?: boolean): AiSession;
  select(id: string): void;
  pin(id: string, pinned: boolean): void;
  rename(id: string, title: string): void;
  remove(id: string): void;
  clear(): void;
  exportSession(format: "md" | "json", sessionId?: string): string;
  branch(messageId: string): void;
  edit(messageId: string, text: string): void;
  regenerate(messageId: string): void;

  model(): AiModel | undefined;
  setModel(providerId: string, model: string): void;
  setMode(mode: AiMode): void;
  setInstructions(text: string): void;
  setParameters(parameters: AiParameters): void;
  context(): { tokens: number; limit: number; ratio: number };
  totals(sessionId?: string): { usage?: AiUsage; cost?: number };
  compact(): void;
  connections(): { id: string; name: string; database: number }[];
  bind(connectionId: string, database: number): void;
  unbind(targetId: string): void;
  bound(targetId: string): boolean;
  revoke(targetId: string): void;
  authorized(targetId: string): boolean;
  target(targetId: string): AiTarget | undefined;

  setDraft(text: string): void;
  quick(prompt: string, attachments?: AiAttachment[]): void;
  attachments(): AiAttachment[];
  attach(attachment: AiAttachment): boolean;
  detach(id: string): void;
  command(targetId: string, command: string): void;
  send(text?: string): void;
  run(sessionId?: string): AiRun | undefined;
  stop(sessionId?: string): void;
  queue(sessionId?: string): AiQueued[];
  editQueued(id: string, text: string): void;
  removeQueued(id: string): void;
  sendNow(id: string): void;
  authorize(requestId: string, scope: AiScope): void;
  enableAgent(requestId: string): void;
  approve(requestId: string, allow: boolean): void;
  resume(requestId: string): void;
}
