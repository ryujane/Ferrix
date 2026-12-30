import { expect, test } from "nsh/test";
import { parseAiCommand } from "./command";

test("AI approvals preserve a single unambiguous UTF-8 argv", () => {
  expect(parseAiCommand('SET "user 1" "中文😃; text" EX 30')).toEqual([
    "SET", "user 1", "中文😃; text", "EX", "30",
  ]);
  expect(parseAiCommand("JSON.SET k '.' '{\"flag\":true}'")).toEqual([
    "JSON.SET", "k", ".", '{"flag":true}',
  ]);
  expect(parseAiCommand('SET empty ""')).toEqual(["SET", "empty", ""]);
});

test("AI approvals reject ambiguous, hidden, private and binary commands", () => {
  for (const input of [
    "", "  ", "PING\nDEL k", "PING\rDEL k", "PING; DEL x", "GET a | DEL b",
    "PING\u2028DEL k", "SET k \u202ex", 'SET k "a"b', "SET k 'unfinished",
    'SET k "\\x0a"', 'SET k "\\xff"', "SET k \\", "AUTH secret", "ACL SETUSER foo",
    "GET \ud800", "GET " + "a".repeat(65536),
  ]) expect(parseAiCommand(input)).toBe(undefined);
});
