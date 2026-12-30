import { cleanup, effect, signal, Text, untracked, View } from "nsh";
import { AlertDialog, Input, Switch } from "nsh/base";
import { Action } from "../../components/action";
import {
  Choice,
  compactInputClass,
  Field,
} from "../../components/form-controls";
import type { AiParameters } from "../../data/ai/contract";
import type { AiState } from "../../data/ai/state";
import { t, translateDynamic } from "../../i18n";

export const tr = (key: string) => translateDynamic(`ai.settings.${key}`);
export const items = (keys: string[]) =>
  keys.map((value) => ({ value, title: tr(value) }));

export async function confirmAction(title: string, message: string) {
  const result = await AlertDialog.show({
    title: tr(title),
    description: message,
    closeOnEscape: true,
    actions: [
      { id: "cancel", label: tr("cancel"), role: "cancel" },
      { id: "continue", label: tr("confirm") },
    ],
  });
  return result.action === "continue";
}

export type SettingsState = Pick<
  AiState,
  | "loading"
  | "vaultLocked"
  | "error"
  | "providers"
  | "preferences"
  | "stats"
  | "saveProvider"
  | "deleteProvider"
  | "savePreferences"
  | "testProvider"
  | "listModels"
  | "exportData"
  | "importData"
  | "resetStats"
>;
export function createEditor(ai: SettingsState) {
  const dirty = signal(false),
    busy = signal(false),
    error = signal(""),
    notice = signal("");
  let active = true;
  cleanup(() => {
    active = false;
  });
  function clear() {
    error.set("");
    notice.set("");
  }
  function edit() {
    if (busy() || !active) return false;
    clear();
    dirty.set(true);
    return true;
  }
  async function run(task: () => Promise<void>) {
    if (!active || busy()) return;
    busy.set(true);
    clear();
    try {
      await task();
    } catch (cause) {
      const code = (cause as { code?: string })?.code;
      error.set(
        tr("failed") +
          (code && /^[A-Z0-9_]{2,50}$/.test(code) ? ` (${code})` : ""),
      );
    } finally {
      busy.set(false);
    }
  }
  function leave(next: () => void) {
    void run(async () => {
      if (dirty() && !(await confirmAction("discard", tr("unsaved")))) return;
      if (!active) return;
      dirty.set(false);
      next();
    });
  }
  function saved(ok: boolean) {
    if (ok) {
      dirty.set(false);
      notice.set(tr("saved"));
    } else error.set(ai.error() || tr("failed"));
    return ok;
  }
  return {
    ai,
    dirty,
    busy,
    error,
    notice,
    edit,
    run,
    leave,
    saved,
    active: () => active,
  };
}

export type Editor = ReturnType<typeof createEditor>;

export function Heading(props: { text: string }) {
  return (
    <Text class="text-(--text-size-14)/(--line-height-20) font-semibold text-foreground">
      {props.text}
    </Text>
  );
}

export function Toggle(props: {
  name: string;
  value: boolean;
  change: (v: boolean) => void;
}) {
  return (
    <View class="flex-row items-center gap-3">
      <Switch
        testID={`ai-${props.name}`}
        accessibilityLabel={tr(props.name)}
        checked={props.value}
        onChange={({ checked }) => props.change(checked)}
        class="h-9 justify-center focus:ring-1 focus:ring-ring"
        trackClass="w-10 h-[22px] rounded-full bg-border checked:bg-primary"
        thumbClass="absolute left-0.5 top-0.5 w-[18px] h-[18px] rounded-full bg-white checked:translate-x-[18px]"
      />
      <Text class="text-(--text-size-12) text-foreground">
        {tr(props.name)}
      </Text>
    </View>
  );
}

export function Option(props: {
  name: string;
  value: string;
  options: { value: string; title: string }[];
  change: (v: string) => void;
}) {
  return (
    <View class="flex-1 min-w-0 gap-1.5">
      <Text class="text-(--text-size-12) text-muted-foreground">
        {tr(props.name)}
      </Text>
      <Choice
        id={`ai-${props.name}`}
        label={tr(props.name)}
        value={props.value}
        items={props.options}
        onChange={props.change}
      />
    </View>
  );
}

// Keep intermediate text such as "0." intact during reactive updates.
export function Numeric(props: {
  name: string;
  value?: number;
  change: (v: number | undefined) => void;
  required?: boolean;
  placeholder?: string;
}) {
  const raw = signal("");
  function parse(s: string) {
    return !s && !props.required
      ? undefined
      : /^(?:\d+\.?\d*|\.\d+)$/.test(s)
        ? Number(s)
        : NaN;
  }
  effect(() => {
    if (!Object.is(props.value, parse(untracked(raw))))
      raw.set(props.value == null ? "" : String(props.value));
  });
  return (
    <Field
      compact
      id={`ai-${props.name}`}
      label={tr(props.name)}
      value={raw()}
      placeholder={props.placeholder ?? (props.required ? "" : tr("inherit"))}
      onChange={(text) => {
        raw.set(text);
        props.change(parse(text));
      }}
    />
  );
}

export function Password(props: {
  id: string;
  label: string;
  value?: string;
  stored: boolean;
  locked: boolean;
  change: (v: string | undefined) => void;
}) {
  return (
    <View class="gap-1">
      <Text class="text-(--text-size-12) text-muted-foreground">
        {props.label}
      </Text>
      <View class="flex-row items-center gap-2">
        <Input
          testID={props.id}
          accessibilityLabel={props.label}
          masked
          readonly={props.locked}
          autoComplete="new-password"
          autoCorrect={false}
          autoCapitalize="none"
          class={`flex-1 ${compactInputClass}`}
          value={props.value ?? ""}
          placeholder={
            props.locked
              ? t("credentials.locked")
              : tr(
                  props.value === ""
                    ? "willClear"
                    : props.stored
                      ? "stored"
                      : "enterSecret",
                )
          }
          onChange={({ value }) => props.change(value || undefined)}
        />
        <If when={!props.locked && (props.value !== undefined || props.stored)}>
          <Action
            compact
            testID={props.id + "-clear"}
            label={tr(props.value !== undefined ? "undo" : "clear")}
            onPress={() =>
              props.change(props.value !== undefined ? undefined : "")
            }
          />
        </If>
      </View>
    </View>
  );
}

export function Parameters(props: {
  value: AiParameters;
  model?: boolean;
  patch: (v: AiParameters) => void;
}) {
  return (
    <View class="gap-3">
      <View class="flex-row gap-3">
        <Numeric
          name="temperature"
          value={props.value.temperature}
          change={(temperature) => props.patch({ temperature })}
        />
        <Numeric
          name="topP"
          value={props.value.topP}
          change={(topP) => props.patch({ topP })}
        />
      </View>
      <View class="flex-row gap-3">
        <Option
          name="effort"
          value={props.value.reasoningEffort || "inherit"}
          options={items([
            "inherit",
            "none",
            "minimal",
            "low",
            "medium",
            "high",
            "xhigh",
            "max",
          ])}
          change={(v) =>
            props.patch({ reasoningEffort: v === "inherit" ? undefined : v })
          }
        />
        <Option
          name="stream"
          value={
            props.value.stream == null
              ? "inherit"
              : props.value.stream
                ? "yes"
                : "no"
          }
          options={items(["inherit", "yes", "no"])}
          change={(v) =>
            props.patch({ stream: v === "inherit" ? undefined : v === "yes" })
          }
        />
      </View>
      <View class="flex-row gap-3">
        <Numeric
          name="thinking"
          value={props.value.thinkingBudget}
          change={(thinkingBudget) => props.patch({ thinkingBudget })}
        />
        <If when={!props.model}>
          <Numeric
            name="maxTokens"
            value={props.value.maxTokens}
            change={(maxTokens) => props.patch({ maxTokens })}
          />
        </If>
      </View>
    </View>
  );
}
