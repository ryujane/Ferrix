import { expect, test } from "nsh/test";
import type { AiTool } from "../../../data/ai/contract";
import {
  canRequest,
  failed,
  prettyJson,
  verifiedKey,
  visible,
} from "./presentation";

test("AI code formatting preserves Redis numeric literals and duplicate fields", () => {
  expect(prettyJson('{"id":9223372036854775807,"id":[1.20,"{,}"]}')).toBe(
    '{\n  "id": 9223372036854775807,\n  "id": [\n    1.20,\n    "{,}"\n  ]\n}',
  );
  expect(prettyJson("bad")).toBe(undefined);
  expect(prettyJson("[".repeat(65) + "]".repeat(65))).toBe(undefined);
  expect(visible("GET \u202eabc")).toBe("GET \\u202eabc");
});

test("AI requests require Agent, an idle session and one command", () => {
  expect(canRequest("ask", false, "GET sample")).toBe(false);
  expect(canRequest("agent", true, "GET sample")).toBe(false);
  expect(canRequest("agent", false, "GET sample\r\nDEL sample")).toBe(false);
  expect(canRequest("agent", false, "GET sample")).toBe(true);
});

test("AI key links only trust a successful tool and the same bound target", () => {
  const target = {
    id: "one",
    connectionId: "a",
    name: "sample",
    database: 2,
    generation: "g",
  };
  const tool: AiTool = {
    id: "read",
    name: "redis",
    targetId: "one",
    command: "GET sample",
    status: "done",
  };
  expect(verifiedKey(tool, target)).toBe(undefined);
  tool.key = "sample";
  expect(verifiedKey(tool, target)).toEqual({ target, key: "sample" });
  expect(verifiedKey({ ...tool, risk: "write" }, target)).toBe(undefined);
  expect(verifiedKey(tool, { ...target, id: "two" })).toBe(undefined);
  expect(verifiedKey(tool, { ...target, generation: "" })).toBe(undefined);
  for (const status of ["unknown", "error", "denied"] as const) {
    expect(failed({ ...tool, status })).toBe(true);
    expect(verifiedKey({ ...tool, status }, target)).toBe(undefined);
  }
});
