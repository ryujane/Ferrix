import { parseAiCommand } from "../../../data/ai/command";
import type { AiTarget, AiTool } from "../../../data/ai/contract";

export const duration = (ms: number) =>
  ms < 1000 ? ms + " ms" : (ms / 1000).toFixed(1) + " s";

export const failed = (tool: AiTool) =>
  tool.status === "error" ||
  tool.status === "denied" ||
  tool.status === "unknown";

// Model text and URLs are never a source of Redis identities.
export function verifiedKey(tool: AiTool, target?: AiTarget) {
  if (
    tool.status !== "done" ||
    (tool.risk && tool.risk !== "read") ||
    !target ||
    target.id !== tool.targetId ||
    typeof tool.key !== "string" ||
    !target.generation
  )
    return;
  return { target, key: tool.key };
}

export function canRequest(
  mode: string | undefined,
  busy: boolean,
  code: string,
) {
  return mode === "agent" && !busy && !!parseAiCommand(code);
}

// Escape formatting controls in review surfaces so they cannot reorder a command.
export const visible = (value: string) =>
  value.replace(
    /[\u0000-\u0008\u000b-\u001f\u007f\u061c\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g,
    (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"),
  );

export function destination(target: AiTarget) {
  return visible(target.name) + " · DB " + target.database;
}

// Validate first, then format the original tokens so Redis integers, duplicate
// fields and escape sequences survive copying. Bound indentation amplification.
export function prettyJson(text: string) {
  if (text.length > 256 * 1024 || !/^\s*[[{]/.test(text)) return;
  try {
    JSON.parse(text);
  } catch {
    return;
  }
  const parts = text.match(/"(?:\\.|[^"\\])*"|[{}[\],:]|[^\s{}[\],:]+/g)!;
  let result = "",
    depth = 0;
  const indent = () => "\n" + "  ".repeat(depth);
  for (let i = 0; i < parts.length; i++) {
    const token = parts[i];
    if (token === "{" || token === "[") {
      result += token;
      if (++depth > 64) return;
      if (parts[i + 1] !== "}" && parts[i + 1] !== "]") result += indent();
    } else if (token === "}" || token === "]") {
      --depth;
      if (parts[i - 1] !== "{" && parts[i - 1] !== "[") result += indent();
      result += token;
    } else if (token === ",") result += "," + indent();
    else result += token === ":" ? ": " : token;
    if (result.length > 512 * 1024) return;
  }
  return result;
}
