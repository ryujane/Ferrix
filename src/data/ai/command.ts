import { privateCommand, tokens } from "../console-parser";

// An approval shows one textual argv. Reject constructs that could be displayed
// differently from the bytes dispatched by the CLI, including hidden line breaks.
const unsafeText = /[\x00-\x1f\x7f-\x9f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff\ud800-\udfff]/u;

export function parseAiCommand(command: string): string[] | undefined {
  if (!command || command.length > 65536 || unsafeText.test(command)) return;
  try {
    const parsed = tokens(command, true);
    if (!parsed.length || parsed.length > 1024 || privateCommand(command)) return;
    const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    const argv: string[] = [];
    for (const token of parsed) {
      const raw = command.slice(token.start, token.end);
      if (!argv.length && !/^[a-z][a-z0-9_.-]*$/i.test(raw)) return;
      if (token.quoted) {
        // Require a single, fully quoted argument. No shell concatenation.
        if (!/^(?:"(?:[^"\\]|\\(?:["\\]|x[\da-fA-F]{2}))*"|'(?:[^'\\]|\\['\\])*')$/.test(raw))
          return;
      } else if (/["'\\;&|`<>#$]/.test(raw)) return;
      const value = decoder.decode(token.bytes);
      if (unsafeText.test(value)) return;
      argv.push(value);
    }
    return argv;
  } catch {
    return;
  }
}
