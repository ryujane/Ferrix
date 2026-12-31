import {
  cleanup,
  computed,
  linkedSignal,
  Scroll,
  signal,
  Text,
  View,
} from "nsh";
import { Input } from "nsh/base";
import { Action } from "../../components/action";
import {
  compactInputClass,
  ErrorText,
  Field,
  Hint,
  Segments,
} from "../../components/form-controls";
import { IconButton } from "../../components/icon-button";
import { Modal } from "../../components/modal";
import { t } from "../../i18n";
import type {
  AiModel,
  AiProvider,
  AiSecret,
  DiscoveredModel,
} from "../../data/ai/contract";
import {
  confirmAction,
  type Editor,
  errorCodeSuffix,
  items,
  Option,
  Password,
  Toggle,
  tr,
} from "./ai-controls";
import {
  duplicateProvider,
  editProvider,
  fillModel,
  needsCredentials,
  newProvider,
  type ProviderDraft,
  providerInput,
  providerIssue,
  sameTarget,
} from "./ai-draft";
import { ModelDialog } from "./ai-models";
import { ProviderMark } from "../../components/provider-mark";
import type { Preset } from "../../data/ai/provider-presets";
import { ProviderBrowser } from "./provider-browser";
import { ProviderModels, type SpeedResult } from "./provider-models";

const emptyCatalog: ReadonlyMap<string, DiscoveredModel> = new Map();

function indexModels(models: DiscoveredModel[]) {
  return new Map(models.map((info) => [info.id, info]));
}

const protocols = [
  { value: "openai", title: "OpenAI · Chat Completions" },
  { value: "responses", title: "OpenAI · Responses" },
  { value: "anthropic", title: "Anthropic · Messages" },
];

export function Providers(props: { editor: Editor; onUnlock: () => void }) {
  const e = props.editor;
  const custom = signal(false);
  const query = signal("");
  function closeCustom() {
    e.leave(() => custom.set(false));
  }
  // Keep the same form mounted when a preset first acquires a saved ID.
  const selected = signal<{ id: string; key: string }>();
  function select(id: string) {
    selected.set({ id, key: id });
  }
  return (
    <View class="flex-1 min-h-0">
      <ProviderBrowser
        editor={e}
        query={query}
        selected={selected()}
        select={select}
        openCustom={() => e.leave(() => custom.set(true))}
        renderProvider={(entry) => (
          <If when={!custom()}>
            <ProviderForm
              editor={e}
              saved={entry().saved}
              preset={entry().preset}
              name={entry().name}
              pin={(id) => selected.set({ id, key: entry().id })}
              select={select}
              close={() => selected.set(undefined)}
            />
          </If>
        )}
      />
      <If when={custom()}>
        <Modal
          id="ai-provider-dialog"
          title={tr("new")}
          width={660}
          height={620}
          headerHeight={60}
          onClose={closeCustom}
        >
          <ProviderForm
            editor={e}
            custom
            onUnlock={() => {
              custom.set(false);
              props.onUnlock();
            }}
            pin={(id) => {
              query.set("");
              select(id);
            }}
            select={select}
            close={closeCustom}
          />
        </Modal>
      </If>
    </View>
  );
}

function ProviderForm(props: {
  editor: Editor;
  saved?: AiProvider;
  pin: (id: string) => void;
  select: (id: string) => void;
  custom?: boolean;
  preset?: Preset;
  name?: string;
  onUnlock?: () => void;
  close: () => void;
}) {
  const e = props.editor,
    ai = e.ai;
  const { saved, custom, preset } = props;
  const provider = saved ?? newProvider(preset ?? "custom", props.name ?? "");
  if (preset) provider.enabled = false;
  // A vault transition invalidates pending credentials and discovery results,
  // but leaves the endpoint and model edits intact.
  const locked = computed(() => ai.vaultLocked());
  const secret = linkedSignal<AiSecret>(() => {
    locked();
    return {};
  });
  const fetched = linkedSignal<DiscoveredModel[] | undefined>(() => {
    locked();
    return undefined;
  });
  const fields = signal({ saved, provider });
  const p = () => fields().provider;
  const draft = (): ProviderDraft => ({ ...fields(), secret: secret() });
  function setDraft(next: ProviderDraft) {
    fields.set({ saved: next.saved, provider: next.provider });
    if (next.secret !== secret()) secret.set(next.secret);
  }
  const speeds = signal(new Map<string, SpeedResult>(), { equals: false });
  const speedTip = signal<string>();
  let hideTip: number | undefined;
  function showSpeedTip(id?: string, automatic = false) {
    clearTimeout(hideTip);
    speedTip.set(id);
    if (automatic) hideTip = setTimeout(() => speedTip.set(undefined), 3000);
  }
  cleanup(() => clearTimeout(hideTip));
  function clearProbeResults() {
    fetched.set(undefined);
    showSpeedTip();
    if (speeds().size) speeds.set(new Map());
  }
  const editing = signal<{ initial?: AiModel }>();
  const changed = () => !!fields().saved && !sameTarget(fields().saved!, p());
  const blocked = (request: boolean) =>
    ai.vaultLocked() && needsCredentials(draft(), request);
  const savedTarget = computed(
    () => !!fields().saved && !changed() && secret().apiKey === undefined,
  );
  const cached = computed(async () => {
    if (!savedTarget() || (locked() && blocked(true))) return emptyCatalog;
    return indexModels(await ai.cachedModels(provider.id));
  });
  const discovered = computed(() => {
    const models = fetched();
    if (models) return indexModels(models);
    return savedTarget() && !blocked(true)
      ? (cached() ?? emptyCatalog)
      : emptyCatalog;
  });
  // Discovery for a draft is published only with that exact configuration.
  const pendingCatalog = () => (savedTarget() ? undefined : fetched());
  let timer: number | undefined;
  let pinned = false;
  // A failed or declined change stays editable, but don't retry it on blur or exit.
  let paused = false;
  function unschedule() {
    clearTimeout(timer);
    timer = undefined;
  }
  async function save() {
    unschedule();
    if (!e.dirty()) return true;
    paused = true;
    const issue = providerIssue(draft());
    if (issue || blocked(false)) {
      e.error.set(tr(issue || "locked"));
      return false;
    }
    if (changed()) {
      const current = p();
      const target = [
        current.protocol,
        current.baseUrl,
        current.auth,
        current.proxy.kind,
        current.proxy.host,
        current.proxy.port || "",
      ].join(" ");
      if (
        !(await confirmAction("target", tr("targetHint") + "\n\n" + target)) ||
        !e.active() ||
        blocked(false)
      )
        return false;
    }
    if (!pinned && !custom) props.pin(provider.id);
    const ok = await ai.saveProvider(providerInput(draft()), pendingCatalog());
    if (!e.saved(ok) || !e.active()) return false;
    if (!pinned && custom) props.pin(provider.id);
    pinned = true;
    // Read back the native presence flags, never retain the submitted key.
    const stored = ai.providers().find((item) => item.id === provider.id)!;
    setDraft({ saved: stored, provider: stored, secret: {} });
    paused = false;
    return true;
  }
  function commit() {
    unschedule();
    if (e.dirty())
      void e.run(async () => {
        await save();
      });
  }
  function schedule() {
    unschedule();
    if (!paused && e.dirty()) timer = setTimeout(commit, 400);
  }
  e.registerProvider({
    dialogOpen: () => !!custom || !!editing(),
    async saveBeforeLeave() {
      unschedule();
      // Invalid or locked drafts still use the editor's discard confirmation.
      if (paused || providerIssue(draft()) || blocked(false)) return true;
      return save();
    },
  });
  cleanup(() => {
    unschedule();
    if (
      e.dirty() &&
      !paused &&
      !e.busy() &&
      !e.error() &&
      !changed() &&
      !blocked(false) &&
      !providerIssue(draft())
    )
      void ai.saveProvider(providerInput(draft()), pendingCatalog());
    secret.set({});
  });
  function patch(change: Partial<AiProvider>, immediate = false) {
    if (!e.edit()) return;
    paused = false;
    const next = editProvider(draft(), change);
    if (!sameTarget(next.provider, p())) clearProbeResults();
    setDraft(next);
    if (immediate) commit();
    else schedule();
  }
  function updateModels(models: AiModel[]) {
    patch({ models }, true);
  }
  function editModel(id?: string) {
    e.error.set("");
    editing.set({
      initial: id ? p().models.find((m) => m.id === id) : undefined,
    });
  }
  function applyModel(next?: AiModel, close = false) {
    const original = editing()?.initial;
    const models = p().models;
    patch(
      {
        models: !next
          ? models.filter((m) => m.id !== original?.id)
          : original
            ? models.map((m) => (m.id === original.id ? next : m))
            : [...models, next],
      },
      close,
    );
    if (close) editing.set(undefined);
  }
  function changeKey(apiKey?: string) {
    if (ai.vaultLocked() || !e.edit()) return;
    paused = false;
    unschedule();
    clearProbeResults();
    secret.set({ apiKey });
  }
  function request(model?: AiModel) {
    void e.run(async () => {
      if (blocked(true) || !(await save())) return;
      const issue = providerIssue(draft());
      if (issue) {
        e.error.set(tr(issue));
        return;
      }
      const input = providerInput(draft());
      if (model) {
        // A catalog entry can be tested without adding it to the user's models.
        input.provider = { ...input.provider, models: [model] };
        showSpeedTip();
        speeds.update((rows) => rows.set(model.id, "testing"));
        try {
          const { latencyMs } = await ai.testProvider(input, model.id);
          speeds.update((rows) => rows.set(model.id, latencyMs));
        } catch (cause) {
          const failure = { code: errorCodeSuffix(cause) };
          speeds.update((rows) => rows.set(model.id, failure));
        } finally {
          if (e.active() && !blocked(true)) showSpeedTip(model.id, true);
        }
        return;
      }
      const results = await ai.listModels(input);
      if (!e.active() || blocked(true)) return;
      fetched.set(results);
      const catalog = discovered();
      const current = p();
      const models = current.models.map((model) => {
        const info = catalog.get(model.id);
        return info ? fillModel(model, info) : model;
      });
      const updated = models.some((model, i) => model !== current.models[i]);
      if (updated) {
        setDraft(editProvider(draft(), { models }));
        e.dirty.set(true);
        if (!(await save())) return;
      }
      if (!results.length) e.error.set(tr("noModelsFound"));
    });
  }
  function remove() {
    void e.run(async () => {
      const saved = fields().saved;
      if (
        !saved ||
        !(await confirmAction(
          "delete",
          tr("deleteHint") + "\n" + saved.name,
        )) ||
        !e.active()
      )
        return;
      if (e.saved(await ai.deleteProvider(saved.id)) && e.active())
        props.close();
    });
  }
  function duplicate() {
    void e.run(async () => {
      if (!(await save())) return;
      const source = fields().saved;
      if (!source) return;
      const copy = duplicateProvider(
        source,
        source.name + " " + tr("copySuffix"),
      );
      if (e.saved(await ai.saveProvider({ provider: copy })) && e.active())
        props.select(copy.id);
    });
  }
  return (
    <View class="flex-1 min-w-0 min-h-0">
      <View class={custom ? "flex-1 min-h-0 px-4" : "flex-1 min-h-0"}>
        <Scroll
          class="flex-1 min-h-0"
          testID="ai-provider-detail"
          contentStyle={
            custom ? { padding: 14, gap: 12 } : { gap: 12, paddingBottom: 12 }
          }
        >
          <If when={!custom}>
            <View class="flex-row items-center gap-2 px-1">
              <ProviderMark size={30} url={p().baseUrl} />
              <View class="flex-1 min-w-0 gap-1">
                <Input
                  testID="ai-name"
                  accessibilityLabel={tr("name")}
                  value={p().name}
                  placeholder={tr("name")}
                  readonly={e.busy()}
                  class="h-8 min-w-0 px-1 rounded-md text-(--text-size-16) font-semibold text-foreground hover:bg-accent focus:ring-1 focus:ring-ring"
                  onChange={({ value }) => patch({ name: value })}
                />
                <Hint>
                  {protocols.find((v) => v.value === p().protocol)?.title}
                </Hint>
              </View>
              <If when={!!fields().saved}>
                <IconButton
                  testID="ai-copy-provider"
                  label={tr("copy")}
                  icon="copy"
                  disabled={e.busy()}
                  onPress={duplicate}
                />
                <IconButton
                  testID="ai-delete-provider"
                  label={tr("delete")}
                  icon="trash"
                  disabled={e.busy()}
                  onPress={remove}
                />
              </If>
              <Toggle
                name="provider-enabled"
                label={tr("enabled") + " · " + p().name}
                value={p().enabled}
                disabled={e.busy() || blocked(false)}
                change={(enabled) => patch({ enabled }, true)}
              />
            </View>
            <View class="gap-2">
              <Text class="px-3 font-medium text-(--text-size-13) text-muted-foreground">
                {tr("endpoint")}
              </Text>
              <View class="rounded-xl border border-border bg-workspace">
                <View class="flex-row items-center px-4 py-3 gap-3">
                  <Text class="flex-1 font-medium text-(--text-size-13) text-foreground">
                    API Key
                  </Text>
                  <View class="w-3/5 min-w-0">
                    <If
                      when={p().auth !== "none"}
                      else={<Hint>{tr("noKey")}</Hint>}
                    >
                      <Password
                        inline
                        id="ai-key"
                        locked={ai.vaultLocked()}
                        label="API Key"
                        stored={!changed() && p().hasApiKey}
                        value={secret().apiKey}
                        change={changeKey}
                        commit={schedule}
                      />
                    </If>
                  </View>
                </View>
                <View class="flex-row items-center px-4 py-3 gap-3 border-t border-border">
                  <Text class="flex-1 font-medium text-(--text-size-13) text-foreground">
                    {tr(p().fullUrl ? "fullUrl" : "baseUrl")}
                  </Text>
                  <Input
                    testID="ai-url"
                    accessibilityLabel={tr("url")}
                    class={`w-3/5 ${compactInputClass}`}
                    value={p().baseUrl}
                    readonly={e.busy()}
                    autoCapitalize="none"
                    autoCorrect={false}
                    autoComplete="off"
                    onChange={({ value }) => patch({ baseUrl: value })}
                    onSubmit={commit}
                  />
                </View>
              </View>
            </View>
          </If>
          <If when={custom}>
            <View class="gap-3">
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
                options={protocols}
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
                  change={changeKey}
                  commit={schedule}
                />
              </If>
              <Hint>{tr(fields().saved ? "keyHint" : "newKeyHint")}</Hint>
            </View>
          </If>
          <If when={!custom}>
            <ProviderModels
              editor={e}
              provider={p()}
              discovered={discovered()}
              fetch={() => request()}
              test={request}
              speed={(id) => speeds().get(id)}
              speedTip={speedTip()}
              onSpeedTip={(id, open) => {
                if (open) showSpeedTip(id);
                else if (speedTip() === id) showSpeedTip();
              }}
              fetchLocked={blocked(true)}
              locked={blocked(false)}
              edit={editModel}
              update={updateModels}
            />
          </If>
        </Scroll>
      </View>
      <If when={custom}>
        <View class="border-t border-border bg-chrome px-7 py-4 gap-2">
          <ErrorText message={e.error()} />
          <If when={ai.vaultLocked()}>
            <View class="flex-row items-center gap-2">
              <View class="flex-1">
                <Hint>{tr("locked")}</Hint>
              </View>
              <Action
                testID="ai-provider-unlock"
                label={t("credentials.unlock")}
                disabled={e.busy()}
                onPress={() => e.leave(() => props.onUnlock?.())}
              />
            </View>
          </If>
          <View class="flex-row items-center gap-3">
            <View class="flex-1 min-w-0">
              <If when={!e.busy() && !!e.notice()}>
                <Hint>{e.notice()}</Hint>
              </If>
            </View>
            <Action
              testID="ai-provider-back"
              label={tr("backToList")}
              primary
              disabled={e.busy()}
              onPress={props.close}
            />
          </View>
        </View>
      </If>
      <If when={!!editing()}>
        <ModelDialog
          initial={editing()?.initial}
          anthropic={p().protocol === "anthropic"}
          busy={e.busy()}
          locked={blocked(false)}
          error={e.error()}
          lookup={(id) => discovered().get(id)}
          exists={(id) => p().models.some((m) => m.id === id)}
          close={() => {
            editing.set(undefined);
            if (!paused) commit();
          }}
          apply={applyModel}
        />
      </If>
    </View>
  );
}
