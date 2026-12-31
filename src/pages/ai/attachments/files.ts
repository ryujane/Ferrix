import type { AiAttachment } from "../../../data/ai/contract";

export const maxFiles = 8;
export const maxBytes = 5 * 1024 * 1024;
const images = ["png", "jpeg", "jpg", "gif", "webp"];
const texts = ["json", "csv", "txt", "log", "redis", "lua"];
export const extensions = [...images, ...texts];

export function fits(current: AiAttachment[], size: number) {
  return (
    current.length < maxFiles &&
    size > 0 &&
    size <= maxBytes &&
    current.reduce((total, item) => total + item.size, size) <= 2 * maxBytes
  );
}

// Never pass links, network shares or user-supplied Markdown URLs to the reader.
export function localFile(uri: string) {
  return /^file:\/\/\/(?![\\/]|%2f|%5c)/i.test(uri) && !/[?#\0]/.test(uri);
}

function imageType(data: Uint8Array) {
  const starts = (...prefix: number[]) => prefix.every((n, i) => data[i] === n);
  if (starts(137, 80, 78, 71, 13, 10, 26, 10)) return "png";
  if (starts(255, 216, 255)) return "jpeg";
  if (starts(71, 73, 70, 56, 55, 97) || starts(71, 73, 70, 56, 57, 97))
    return "gif";
  if (
    starts(82, 73, 70, 70) &&
    String.fromCharCode(...data.subarray(8, 12)) === "WEBP"
  )
    return "webp";
}

function base64(bytes: Uint8Array) {
  // A multiple of three leaves padding only on the final chunk.
  const chunks = [];
  for (let start = 0; start < bytes.length; start += 12288)
    chunks.push(
      btoa(String.fromCharCode(...bytes.subarray(start, start + 12288))),
    );
  return chunks.join("");
}

export async function readFile(file: File): Promise<AiAttachment | undefined> {
  if (!fits([], file.size)) return;
  const name = file.name.split(/[\\/]/).pop() || "image";
  const ext = name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";
  const bytes = await file.bytes();
  const id = crypto.randomUUID(),
    size = bytes.length;
  const type = imageType(bytes);
  if (
    type &&
    (images.includes(ext) || (!ext && file.type === "image/" + type))
  ) {
    if (ext && (ext === "jpg" ? "jpeg" : ext) !== type) return;
    return {
      id,
      name,
      kind: "image",
      mimeType: "image/" + type,
      data: base64(bytes),
      size,
    };
  }
  if (!texts.includes(ext) || type || bytes.includes(0)) return;
  const data = new TextDecoder("utf-8", {
    fatal: true,
    ignoreBOM: true,
  }).decode(bytes);
  if (data)
    return { id, name, kind: "text", mimeType: "text/plain", data, size };
}
