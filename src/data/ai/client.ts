import {
  AiChat,
  AiFiles,
  AiPreview,
  AiStore,
  type RedisSession,
} from "ferrix/native";
import type {
  AiAttachment,
  AiEvent,
  AiPreferences,
  AiProviderInput,
  AiRequest,
  AiScope,
  AiSession,
  AiSnapshot,
  AiTarget,
  AiTestResult,
} from "./contract";

// Keep serialization at the native boundary. No network calls, credentials,
// live Redis handles or pending decisions are cached by this adapter.
function snapshot(json: string): AiSnapshot {
  return JSON.parse(json);
}

export const aiClient = {
  async load() {
    return snapshot(await AiStore.load());
  },
  async saveProvider(input: AiProviderInput) {
    return snapshot(await AiStore.saveProvider(JSON.stringify(input)));
  },
  async deleteProvider(id: string) {
    return snapshot(await AiStore.deleteProvider(id));
  },
  async savePreferences(preferences: AiPreferences) {
    return snapshot(await AiStore.savePreferences(JSON.stringify(preferences)));
  },
  async saveSession(session: AiSession) {
    return snapshot(await AiStore.saveSession(JSON.stringify(session)));
  },
  async deleteSession(id: string) {
    return snapshot(await AiStore.deleteSession(id));
  },
  async clearHistory() {
    return snapshot(await AiStore.clearHistory());
  },
  async resetStats() {
    return snapshot(await AiStore.resetStats());
  },
  async importData(json: string) {
    return snapshot(await AiStore.importData(json));
  },
  async exportData(): Promise<string> {
    return AiStore.exportData();
  },
  async saveFile(format: "md" | "json", content: string): Promise<boolean> {
    return AiFiles.saveFile(format, content);
  },
  async readAttachment(uri: string): Promise<AiAttachment> {
    return JSON.parse(await AiFiles.readAttachment(uri));
  },
  redact(content: string, fields: string[], keys: string[]): string {
    return AiPreview.redact(content, fields, keys);
  },
  async testProvider(
    input: AiProviderInput,
    model: string,
  ): Promise<AiTestResult> {
    return JSON.parse(await AiChat.testProvider(JSON.stringify(input), model));
  },
  async listModels(input: AiProviderInput): Promise<string[]> {
    return JSON.parse(await AiChat.listModels(JSON.stringify(input)));
  },
  async bind(sessionId: string, target: AiTarget, session: RedisSession) {
    await AiChat.bind(sessionId, JSON.stringify(target), session);
  },
  async unbind(sessionId: string, targetId: string) {
    await AiChat.unbind(sessionId, targetId);
  },
  async release(sessionId: string) {
    await AiChat.release(sessionId);
  },
  async revoke(sessionId: string, targetId: string) {
    await AiChat.revoke(sessionId, targetId);
  },
  async start(request: AiRequest): Promise<string> {
    return AiChat.start(JSON.stringify(request));
  },
  async poll(runId: string): Promise<AiEvent[]> {
    return JSON.parse(await AiChat.poll(runId));
  },
  async cancel(runId: string) {
    await AiChat.cancel(runId);
  },
  async authorize(runId: string, requestId: string, scope: AiScope) {
    await AiChat.authorize(runId, requestId, scope);
  },
  async approve(runId: string, requestId: string, allow: boolean) {
    await AiChat.approve(runId, requestId, allow);
  },
  async resume(runId: string, requestId: string) {
    await AiChat.resume(runId, requestId);
  },
};
