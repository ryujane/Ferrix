const encoder = new TextEncoder();
type Token = {
  value: string;
  bytes: Uint8Array;
  start: number;
  end: number;
  quoted: boolean;
  complete: boolean;
};

export function tokens(input: string, strict = false): Token[] {
  const result: Token[] = [];
  let at = 0;
  while (at < input.length) {
    if (/\s/.test(input[at])) {
      at++;
      continue;
    }
    const start = at,
      bytes: number[] = [];
    let quote = "",
      quoted = false,
      complete = true;
    while (at < input.length) {
      const c = input[at];
      if (!quote && /\s/.test(c)) break;
      if (c === quote) {
        quote = "";
        at++;
        continue;
      }
      if (!quote && (c === '"' || c === "'")) {
        quote = c;
        quoted = true;
        at++;
        continue;
      }
      if (c === "\\") {
        const next = input[at + 1];
        if (next === undefined) {
          complete = false;
          at++;
          break;
        }
        if (quote === "'" && next !== "'" && next !== "\\") {
          bytes.push(92);
          at++;
          continue;
        }
        if (
          quote === '"' &&
          next === "x" &&
          /^[\da-f]{2}$/i.test(input.slice(at + 2, at + 4))
        ) {
          bytes.push(parseInt(input.slice(at + 2, at + 4), 16));
          at += 4;
          continue;
        }
        const escaped: Record<string, number> = {
          n: 10,
          r: 13,
          t: 9,
          b: 8,
          a: 7,
        };
        if (quote === '"' && escaped[next] !== undefined) {
          bytes.push(escaped[next]);
          at += 2;
          continue;
        }
        const character = String.fromCodePoint(input.codePointAt(at + 1)!);
        bytes.push(...encoder.encode(character));
        at += character.length + 1;
        continue;
      }
      const character = String.fromCodePoint(input.codePointAt(at)!);
      bytes.push(...encoder.encode(character));
      at += character.length;
    }
    complete = complete && !quote;
    if (strict && !complete) throw new Error("Unclosed command argument");
    const binary = new Uint8Array(bytes);
    result.push({
      value: new TextDecoder().decode(binary),
      bytes: binary,
      start,
      end: at,
      quoted,
      complete,
    });
  }
  return result;
}
export const parseConsoleCommand = (input: string) =>
  tokens(input, true).map((token) => token.bytes);

export function privateCommand(input: string): boolean {
  const words = tokens(input).map((token) => token.value.toUpperCase());
  return (
    words[0] === "AUTH" ||
    (words[0] === "HELLO" && words.includes("AUTH")) ||
    (words[0] === "ACL" && words[1] === "SETUSER") ||
    (words[0] === "CONFIG" && words[1] === "SET") ||
    (words[0] === "SENTINEL" && words[1] === "SET") ||
    (words[0] === "MIGRATE" && words.some((word) => word === "AUTH" || word === "AUTH2"))
  );
}
export function consoleDisplayCommand(input: string): string {
  return privateCommand(input)
    ? `${tokens(input)[0]?.value.toUpperCase() ?? ""} ••••`
    : input;
}
