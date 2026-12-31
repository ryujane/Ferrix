import { expect, test } from "nsh/test";
import { fits, localFile, maxBytes, maxFiles, readFile } from "./files";

test("AI limits original bytes and count across the entire draft", () => {
  const file = {
    id: "a",
    kind: "image" as const,
    data: "",
    mimeType: "image/png",
    size: maxBytes,
    name: "sample.png",
  };
  expect(fits([], maxBytes + 1)).toBe(false);
  expect(fits([file], maxBytes)).toBe(true);
  expect(fits([file, file], 1)).toBe(false);
  expect(fits(Array(maxFiles).fill({ ...file, size: 1 }), 1)).toBe(false);
  expect(fits([], 0)).toBe(false);
});

test("AI drops accept only local file URLs", () => {
  expect(localFile("file:///tmp/example%20file.csv")).toBe(true);
  expect(localFile("file:///C:/files/log.txt")).toBe(true);
  for (const uri of [
    "https://example.invalid/image.png",
    "file://host/share",
    "file:////host/share",
    "file:///%5c%5cserver",
    "data:,x",
  ])
    expect(localFile(uri)).toBe(false);
});

test("AI file import checks image signatures and preserves text and base64", async () => {
  const bytes = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
  const photo = await readFile(new File([bytes], "one.PNG"));
  expect(photo?.data).toBe("iVBORw0KGgo=");
  expect(photo?.mimeType).toBe("image/png");
  expect(await readFile(new File(["hello"], "fake.jpg"))).toBe(undefined);
  expect(await readFile(new File(["hello"], "fake.exe"))).toBe(undefined);
  expect(await readFile(new File(["a\0b"], "binary.txt"))).toBe(undefined);
  const text = await readFile(new File(["GET 示例"], "one.redis"));
  expect(text?.size).toBe(10);
  expect(text?.data).toBe("GET 示例");
});
