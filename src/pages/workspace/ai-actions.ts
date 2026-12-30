import type { KeyInventoryEntry, RedisKeyInfo } from "ferrix/native";
import type { EditorSelection } from "nsh/base";
import { parseAiCommand } from "../../data/ai/command";
import type { ConsoleState } from "./console-state";
import { decode } from "./workspace-values";

// Do not include editor drafts, binary data or collection values in a Key
// reference. The value editor has separate explicit JSON and selection actions.
export function keySummary(entry: Pick<KeyInventoryEntry, "key" | "type">, info?: RedisKeyInfo) {
  return {
    key: decode(entry.key) ?? "[binary]",
    type: info?.type ?? entry.type,
    length: info?.length,
    ttlMs: info?.ttlMs,
    memoryBytes: info?.memoryBytes,
  };
}

type ConsoleRow = ReturnType<ConsoleState["history"]>[number];
const readable = new Set([
  "GET", "TYPE", "TTL", "PTTL", "STRLEN", "JSON.GET", "JSON.TYPE",
  "HGET", "HLEN", "LLEN", "SCARD", "ZCARD", "XLEN", "DBSIZE", "PING",
  "EXISTS", "MEMORY", "OBJECT",
]);

export function consoleSummary(command: string, row?: ConsoleRow, selection?: string) {
  const argv = parseAiCommand(command);
  const verb = argv?.[0].toUpperCase();
  const errorCode = row?.failed
    ? /^\(error\) ([A-Z_]{2,40})\b/.exec(row.output)?.[1]
    : undefined;
  // A console transcript has no structured field boundaries. Drop write
  // payloads, administrative output, streaming events and unparsed input.
  if (!argv || !verb || !readable.has(verb)) {
    return {
      command: verb ?? "[redacted]",
      arguments: "[redacted]",
      failed: row?.failed,
      errorCode,
    };
  }
  if (selection) return { argv, selection };
  return { argv, output: row?.output, failed: row?.failed };
}

export function selectedValue(value: string, selection?: EditorSelection) {
  if (!selection) return "";
  const { anchor, head } = selection;
  if (anchor.line === head.line && anchor.column === head.column) return "";
  const [start, end] = anchor.line < head.line ||
      (anchor.line === head.line && anchor.column < head.column)
    ? [anchor, head] : [head, anchor];
  const lines = value.split("\n").slice(start.line, end.line + 1);
  if (!lines.length) return "";
  lines[lines.length - 1] = lines[lines.length - 1].slice(0, end.column);
  lines[0] = lines[0].slice(start.column);
  return lines.join("\n");
}
