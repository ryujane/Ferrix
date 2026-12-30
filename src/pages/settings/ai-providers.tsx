import {
  cleanup,
  effect,
  Scroll,
  signal,
  Text,
  untracked,
  View,
  windowSize,
} from "nsh";
import { Button } from "nsh/base";
import { Action } from "../../components/action";
import { Choice, Field, Hint, Segments } from "../../components/form-controls";
import type { AiProvider, AiProxy, AiSecret } from "../../data/ai/contract";
import {
  confirmAction,
  type Editor,
  Heading,
  items,
  Numeric,
  Option,
  Password,
  Toggle,
  tr,
} from "./ai-controls";
import {
  duplicateProvider,
  editProvider,
  needsCredentials,
  newProvider,
  type Preset,
  presets,
  type ProviderDraft,
  providerInput,
  providerIssue,
  sameTarget,
  validHeader,
} from "./ai-draft";
import { Models } from "./ai-models";

const presetTitle = (key: string) => (/^[a-z]/.test(key) ? tr(key) : key);
const presetItems = () =>
  Object.keys(presets).map((value) => ({ value, title: presetTitle(value) }));

export function Providers(props: { editor: Editor }) {
  const e = props.editor,
    ai = e.ai;
  const preset = signal<Preset>("OpenAI");
  const first = ai.providers()[0];
  const draft = signal<ProviderDraft>({
    saved: first,
    provider: first ?? newProvider("OpenAI", "OpenAI"),
    secret: {},
  });
  const p = () => draft().provider,
    secret = () => draft().secret;
  const tab = signal("endpoint"),
    model = signal(p().models[0]?.id ?? "");
  const discovered = signal<string[]>([]),
    header = signal("");
  const changed = () => !!draft().saved && !sameTarget(draft().saved!, p());
  const blocked = (request: boolean) =>
    ai.vaultLocked() && needsCredentials(draft(), request);
  // Keep non-secret edits and provider selection across a lock. A pending
  // confirmation must never resume with credentials entered before the lock.
  effect(() => {
    if (ai.vaultLocked()) {
      draft.set({ ...untracked(draft), secret: {} });
      discovered.set([]);
    }
  });
  cleanup(() => draft.set({ ...draft(), secret: {} }));

  function load(provider: AiProvider, saved?: AiProvider) {
    draft.set({ provider, saved, secret: {} });
    tab.set("endpoint");
    model.set(provider.models[0]?.id ?? "");
    discovered.set([]);
    header.set("");
    e.dirty.set(!saved);
  }
  function patch(change: Partial<AiProvider>) {
    if (!e.edit()) return;
    const next = editProvider(draft(), change);
    if (!sameTarget(next.provider, p())) discovered.set([]);
    draft.set(next);
  }
  function proxy(change: Partial<AiProxy>) {
    patch({ proxy: { ...p().proxy, ...change } });
  }
  function credentials(change: AiSecret) {
    if (ai.vaultLocked() || !e.edit()) return;
    discovered.set([]);
    draft.set({ ...draft(), secret: { ...secret(), ...change } });
  }
  function changeHeader(key: string, value?: string) {
    const headers = { ...secret().headers };
    if (value == null) delete headers[key];
    else headers[key] = value;
    credentials({ headers });
  }
  function addHeader() {
    const key = header().trim();
    if (!validHeader(key, p().headers)) {
      e.error.set(tr("invalidHeader"));
      return;
    }
    patch({ headers: [...p().headers, key] });
    header.set("");
  }
  function submit(kind: "save" | "test" | "discover") {
    void e.run(async () => {
      if (blocked(kind !== "save")) return;
      const issue = providerIssue(draft());
      if (issue) {
        e.error.set(tr(issue));
        return;
      }
      const current = p(),
        id = model();
      if (changed()) {
        const target = [
          current.protocol,
          current.baseUrl,
          current.auth,
          current.proxy.kind,
          current.proxy.host,
          current.proxy.port || "",
        ].join(" ");
        if (
          !(await confirmAction(
            "target",
            tr("targetHint") + "\n\n" + target,
          )) ||
          !e.active() ||
          blocked(kind !== "save")
        )
          return;
      }
      const input = providerInput(draft());
      if (kind === "test") {
        const result = await ai.testProvider(input, id);
        e.notice.set(tr("tested") + " · " + result.latencyMs + " ms");
      } else if (kind === "discover") {
        const ids = await ai.listModels(input);
        discovered.set([...new Set(ids.filter((s) => s.trim()))]);
        e.notice.set(tr("found") + " · " + discovered().length);
      } else if (e.saved(await ai.saveProvider(input))) {
        const saved = ai.providers().find((v) => v.id === current.id);
        if (saved) draft.set({ provider: saved, saved, secret: {} });
        else draft.set({ ...draft(), secret: {} });
      }
    });
  }
  function remove() {
    void e.run(async () => {
      const id = p().id;
      if (
        !(await confirmAction("delete", tr("deleteHint") + "\n" + p().name)) ||
        !e.active()
      )
        return;
      if (!e.saved(await ai.deleteProvider(id))) return;
      const next = ai.providers()[0];
      load(next ?? newProvider("OpenAI", "OpenAI"), next);
      e.dirty.set(false);
    });
  }
  function duplicate() {
    // Only the saved endpoint has passed native checks against the source
    // credentials. The new provider ID cannot perform that comparison.
    const saved = draft().saved;
    if (!saved) return;
    const issue = providerIssue(draft());
    if (issue === "invalidUrl" || issue === "invalidProxy") {
      e.error.set(tr(issue));
      return;
    }
    const savedIssue = providerIssue({ saved, provider: saved, secret: {} });
    if (savedIssue) {
      e.error.set(tr(savedIssue));
      return;
    }
    e.leave(() =>
      load(duplicateProvider(saved, saved.name + " " + tr("copySuffix"))),
    );
  }
  const narrow = () => windowSize().width < 960;
  return (
    <View class="flex-1 min-h-0 flex-row">
      <Scroll
        testID="ai-provider-list"
        class="shrink-0 border-r border-border bg-chrome"
        style={{ width: narrow() ? 136 : 176 }}
        contentStyle={{ padding: 10, gap: 8 }}
      >
        <Heading text={tr("providers")} />
        <Choice
          id="ai-preset"
          label={tr("preset")}
          value={preset()}
          items={presetItems()}
          onChange={(v) => preset.set(v as Preset)}
        />
        <Action
          testID="ai-add-provider"
          icon="plus"
          label={tr("new")}
          disabled={e.busy()}
          onPress={() =>
            e.leave(() => load(newProvider(preset(), presetTitle(preset()))))
          }
        />
        <Each of={ai.providers()} key={(v) => v.id}>
          {(v) => (
            <Button
              testID={"ai-provider-" + v().id}
              accessibilityLabel={v().name}
              class={`rounded-md p-2 gap-1 ${v().id === p().id ? "bg-selected" : "hover:bg-accent"}`}
              onPress={() => e.leave(() => load(v(), v()))}
            >
              <Text class="text-(--text-size-13) font-medium text-foreground">
                {v().name}
              </Text>
              <Text class="text-(--text-size-11) text-muted-foreground">
                {tr(v().enabled ? "enabled" : "disabled")} · {v().models.length}
              </Text>
            </Button>
          )}
        </Each>
        <If when={!draft().saved}>
          <View class="rounded-md bg-selected p-2 gap-1">
            <Text class="text-(--text-size-13) text-foreground">
              {p().name}
            </Text>
            <Hint>{tr("draft")}</Hint>
          </View>
        </If>
      </Scroll>
      <View class="flex-1 min-w-0 min-h-0">
        <View class="gap-2 p-3 border-b border-border">
          <View class="flex-row flex-wrap gap-2 items-center">
            <Action
              testID="ai-save-provider"
              label={tr("save")}
              primary
              disabled={e.busy() || blocked(false)}
              onPress={() => submit("save")}
            />
            <Action
              testID="ai-test"
              label={tr("test")}
              disabled={e.busy() || !model() || blocked(true)}
              onPress={() => submit("test")}
            />
            <Action
              testID="ai-copy-provider"
              label={tr("copy")}
              disabled={e.busy() || !draft().saved}
              onPress={duplicate}
            />
            <Action
              testID="ai-delete-provider"
              label={tr("delete")}
              disabled={e.busy() || !draft().saved}
              onPress={remove}
            />
          </View>
          <Segments
            id="ai-provider-tab"
            value={tab()}
            items={items(["endpoint", "models", "advanced"])}
            onChange={tab.set}
          />
        </View>
        <Scroll
          class="flex-1 min-h-0"
          testID="ai-provider-detail"
          contentStyle={{ padding: 14, gap: 12 }}
        >
          <If when={changed()}>
            <Hint>{tr("targetHint")}</Hint>
          </If>
          <If when={tab() === "endpoint"}>
            <View class="flex-row gap-3 items-end">
              <Field
                compact
                id="ai-name"
                label={tr("name")}
                value={p().name}
                onChange={(name) => patch({ name })}
              />
              <Toggle
                name="enabled"
                value={p().enabled}
                change={(enabled) => patch({ enabled })}
              />
            </View>
            <Option
              name="protocol"
              value={p().protocol}
              options={[
                { value: "openai", title: "OpenAI · Chat Completions" },
                { value: "responses", title: "OpenAI · Responses" },
                { value: "anthropic", title: "Anthropic · Messages" },
              ]}
              change={(v) => patch({ protocol: v as AiProvider["protocol"] })}
            />
            <Segments
              id="ai-url-kind"
              value={p().fullUrl ? "fullUrl" : "baseUrl"}
              items={items(["baseUrl", "fullUrl"])}
              onChange={(v) => patch({ fullUrl: v === "fullUrl" })}
            />
            <Field
              compact
              id="ai-url"
              label={tr("url")}
              value={p().baseUrl}
              onChange={(baseUrl) => patch({ baseUrl })}
            />
            <Hint>{tr("urlHint")}</Hint>
            <Option
              name="auth"
              value={p().auth}
              options={[
                { value: "bearer", title: "Bearer" },
                { value: "x-api-key", title: "x-api-key" },
                { value: "none", title: tr("noKey") },
              ]}
              change={(v) => patch({ auth: v as AiProvider["auth"] })}
            />
            <If when={p().auth !== "none"}>
              <Password
                id="ai-key"
                locked={ai.vaultLocked()}
                label="API Key"
                stored={!changed() && p().hasApiKey}
                value={secret().apiKey}
                change={(apiKey) => credentials({ apiKey })}
              />
            </If>
            <Hint>{tr("keyHint")}</Hint>
            <If
              when={p().models.length > 0}
              else={
                <Action
                  label={tr("configureModels")}
                  onPress={() => tab.set("models")}
                />
              }
            >
              <Option
                name="testModel"
                value={model()}
                options={p().models.map((m) => ({ value: m.id, title: m.id }))}
                change={model.set}
              />
            </If>
          </If>
          <If when={tab() === "models"}>
            <Models
              models={p().models}
              discovered={discovered()}
              active={model()}
              busy={e.busy()}
              discoveryBlocked={blocked(true)}
              select={model.set}
              update={(models) => patch({ models })}
              discover={() => submit("discover")}
            />
          </If>
          <If when={tab() === "advanced"}>
            <View class="flex-row gap-3 items-end">
              <Numeric
                required
                name="timeout"
                value={p().timeoutMs}
                change={(v) => patch({ timeoutMs: v! })}
              />
              <Toggle
                name="stream"
                value={p().stream}
                change={(stream) => patch({ stream })}
              />
            </View>
            <Option
              name="proxy"
              value={p().proxy.kind}
              options={items(["system", "direct", "http", "socks5"])}
              change={(v) =>
                proxy({
                  kind: v as AiProxy["kind"],
                  ...(["system", "direct"].includes(v)
                    ? { host: "", username: "", port: 0 }
                    : {}),
                })
              }
            />
            <If when={["http", "socks5"].includes(p().proxy.kind)}>
              <View class="flex-row gap-2">
                <Field
                  compact
                  id="ai-host"
                  label={tr("host")}
                  value={p().proxy.host}
                  onChange={(host) => proxy({ host })}
                />
                <Numeric
                  required
                  name="port"
                  value={p().proxy.port}
                  change={(n) => proxy({ port: n! })}
                />
              </View>
              <Field
                compact
                id="ai-user"
                label={tr("user")}
                value={p().proxy.username}
                onChange={(username) => proxy({ username })}
              />
              <Password
                id="ai-password"
                locked={ai.vaultLocked()}
                label={tr("password")}
                stored={!changed() && p().proxy.hasPassword}
                value={secret().proxyPassword}
                change={(proxyPassword) => credentials({ proxyPassword })}
              />
            </If>
            <Heading text={tr("headers")} />
            <Hint>{tr("headerHint")}</Hint>
            <View class="flex-row gap-2 items-end">
              <Field
                compact
                id="ai-header-name"
                label={tr("header")}
                value={header()}
                onChange={header.set}
              />
              <Action
                testID="ai-add-header"
                label={tr("add")}
                disabled={e.busy() || ai.vaultLocked()}
                onPress={addHeader}
              />
            </View>
            <Each of={p().headers} key={(name) => name}>
              {(name) => (
                <View class="flex-row gap-2 items-end">
                  <View class="flex-1">
                    <Password
                      id={`ai-header-${name()}`}
                      locked={ai.vaultLocked()}
                      label={name()}
                      stored={
                        !changed() && !!draft().saved?.headers.includes(name())
                      }
                      value={secret().headers?.[name()]}
                      change={(v) => changeHeader(name(), v)}
                    />
                  </View>
                  <Action
                    label={tr("remove")}
                    disabled={e.busy() || ai.vaultLocked()}
                    onPress={() => {
                      changeHeader(name());
                      patch({
                        headers: p().headers.filter((k) => k !== name()),
                      });
                    }}
                  />
                </View>
              )}
            </Each>
          </If>
        </Scroll>
      </View>
    </View>
  );
}
