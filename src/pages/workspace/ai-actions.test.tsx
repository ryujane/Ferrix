import { expect, open, test } from "nsh/test";
import { consoleSummary, keySummary, selectedValue } from "./ai-actions";

test("AI key links validate the bound target and preserve UTF-8 and DB", async () => {
  const app = await open("./ai-actions.fixture.tsx");
  await app.press("stale");
  expect(app.texts()).toContain("blocked");
  await app.press("jump");
  expect(app.texts()).toContain("redis/3/键:一");
  await app.press("wrong-db");
  expect(app.texts()).toContain("blocked");
});

test("AI insertion and console navigation cannot execute or replace a draft", async () => {
  const app = await open("./ai-actions.fixture.tsx");
  await app.press("insert");
  expect(app.texts()).toContain("opened");
  await app.press("replace");
  expect(app.texts()).toContain("blocked");
  await app.press("open");
  expect(app.texts()).toContain("opened");
  expect(app.texts()).toContain("redis DB3 [GET k] opens=0 drafts=0");
});

test("AI preview masks sensitive keys and rejects partial secrets before drafting", async () => {
  const app = await open("./ai-actions.fixture.tsx");
  await app.press("preview");
  expect(app.texts()).toContain("masked");
  await app.press("partial");
  expect(app.texts()).toContain("blocked");
  expect(app.texts()).toContain("other DB0 [] opens=0 drafts=1");
  await app.press("clip");
  expect(app.texts()).toContain("clipped");
});

test("AI projections exclude binary keys and private console payloads", () => {
  expect(keySummary({ key: Uint8Array.of(255) }).key).toBe("[binary]");
  for (const command of ["AUTH hidden", "SET k hidden", "CONFIG GET hidden"]) {
    const row = { id: 1, command, output: "hidden", database: 1, failed: false };
    expect(JSON.stringify(consoleSummary(command, row)).includes("hidden")).toBe(false);
  }
  const failed = { id: 1, command: "SET k hidden", output: "(error) NOPERM hidden", database: 1, failed: true };
  expect(consoleSummary(failed.command, failed).errorCode).toBe("NOPERM");
  expect(JSON.stringify(consoleSummary(failed.command, failed)).includes("hidden")).toBe(false);
  expect(consoleSummary('GET "key 1"').argv).toEqual(["GET", "key 1"]);
  expect(selectedValue("abc\n😀def", {
    anchor: { line: 1, column: 2 }, head: { line: 0, column: 1 },
  })).toBe("bc\n😀");
});
