import {
  Image,
  Picker,
  Scroll,
  signal,
  Text,
  View,
  type PasteEvent,
} from "nsh";
import { AlertDialog, Button } from "nsh/base";
import { IconButton } from "../../components/icon-button";
import { aiClient } from "../../data/ai/client";
import type { AiAttachment } from "../../data/ai/contract";
import type { AiState } from "../../data/ai/state";
import {
  extensions,
  fits,
  localFile,
  maxBytes,
  maxFiles,
  readFile,
} from "./attachments/files";
import { m } from "./messages/labels";

export const pasteMaxSize = maxBytes;

async function importFiles(
  ai: AiState,
  pick: () => Promise<(File | string | null)[]>,
) {
  if (ai.locked()) return;
  const session = (ai.current() ?? ai.create()).id;
  const active = () => !ai.locked() && ai.current()?.id === session;
  let error = "fileError";
  try {
    const files = await pick();
    if (!files.length || !active()) return;
    error = "limits";
    if (files.length + ai.attachments().length <= maxFiles) {
      for (const source of files) {
        if (!active()) return;
        error = "limits";
        if (
          !source ||
          (typeof source !== "string" && !fits(ai.attachments(), source.size))
        )
          break;
        error = "fileError";
        const file =
          typeof source === "string"
            ? localFile(source) && (await aiClient.readAttachment(source))
            : await readFile(source);
        if (!active()) return;
        if (!file) break;
        error = "limits";
        if (!fits(ai.attachments(), file.size)) break;
        error = "vision";
        if (file.kind === "image" && ai.model()?.vision === "no") break;
        if (!ai.attach(file)) return; // Panel shows the controller's error.
        error = "";
      }
    }
  } catch {
    // File system errors can include full paths. Never echo them into chat.
    error = "fileError";
  }
  if (error && active())
    await AlertDialog.show({
      title: m("attachment"),
      description: m(error),
      actions: [{ id: "close", label: m("close"), role: "cancel" }],
    });
}

export function addAttachment(
  ai: AiState,
  picker: Pick<typeof Picker, "pickFiles"> = Picker,
) {
  return importFiles(ai, async () => {
    const files = await picker.pickFiles({
      multiple: true,
      limit: maxFiles,
      maxSize: maxBytes,
      filters: [{ name: m("attachment"), extensions }],
    });
    return files.map((item) => item.file);
  });
}

export function pasteAttachments(ai: AiState, event: PasteEvent) {
  // The input itself inserts plain text. A screenshot may also offer a URI.
  if (!event.tooLarge.length && !event.files.length && !event.uris.length)
    return;
  return importFiles(ai, async () =>
    event.tooLarge.length
      ? [null]
      : event.files.length
        ? event.files
        : event.uris,
  );
}

export function dropAttachments(ai: AiState, event: { uris: string[] }) {
  if (event.uris.length) return importFiles(ai, async () => event.uris);
}

function Attachment(props: { item: AiAttachment; remove?: () => void }) {
  const open = signal(false);
  const item = () => props.item;
  const image = () => "data:" + item().mimeType + ";base64," + item().data;
  return (
    <View class="rounded border border-border bg-muted">
      <View class="flex-row items-center gap-1 px-1">
        <Button
          accessibilityLabel={item().name}
          onPress={() => open.set(!open())}
          class="flex-1 min-w-0 flex-row items-center gap-2 px-1 py-1 rounded hover:bg-accent"
        >
          <If when={item().kind === "image"}>
            <Image
              src={image()}
              class="w-7 h-7 rounded"
              style={{ objectFit: "cover" }}
            />
          </If>
          <Text
            class="flex-1 min-w-0 text-(--text-size-12) text-foreground"
            style={{ numberOfLines: 1 }}
          >
            {item().name}
          </Text>
          <Text class="text-(--text-size-11) text-muted-foreground">
            {Math.ceil(item().size / 1024)} KiB {open() ? "▴" : "▾"}
          </Text>
        </Button>
        <If when={!!props.remove}>
          <IconButton
            icon="close"
            size={24}
            label={m("remove")}
            testID="ai-attachment-remove"
            onPress={() => props.remove?.()}
          />
        </If>
      </View>
      <If when={open()}>
        <If when={item().kind === "image"}>
          <Image src={image()} class="h-36" style={{ objectFit: "contain" }} />
        </If>
        <If when={item().kind === "text"}>
          <Scroll class="max-h-36" contentClass="p-2">
            <Text class="font-mono text-(--text-size-11)/(--line-height-16) text-foreground">
              {item().data.slice(0, 8192)}
              {item().data.length > 8192 ? "\n" + m("truncated") : ""}
            </Text>
          </Scroll>
        </If>
      </If>
    </View>
  );
}

export function AttachmentList(props: {
  items: AiAttachment[];
  remove?: (id: string) => void;
}) {
  return (
    <Each of={props.items} key={(item) => item.id}>
      {(item) => (
        <Attachment
          item={item()}
          remove={props.remove ? () => props.remove?.(item().id) : undefined}
        />
      )}
    </Each>
  );
}

export function AiAttachments(props: { ai: AiState }) {
  const files = () => props.ai.attachments();
  return (
    <If when={files().length > 0}>
      <Scroll testID="ai-attachments" class="max-h-48" contentClass="gap-1">
        <If
          when={
            props.ai.model()?.vision === "no" &&
            files().some((file) => file.kind === "image")
          }
        >
          <Text class="text-(--text-size-12) text-destructive">
            {m("vision")}
          </Text>
        </If>
        <AttachmentList items={files()} remove={(id) => props.ai.detach(id)} />
      </Scroll>
    </If>
  );
}
