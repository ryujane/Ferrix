import { Scroll, signal, View } from "nsh";
import { Action } from "../../components/action";
import { Field, Hint, Segments } from "../../components/form-controls";
import type {
  AiBudget,
  AiPreferences,
  AiTemplate,
} from "../../data/ai/contract";
import {
  confirmAction,
  type Editor,
  Heading,
  items,
  Numeric,
  Option,
  Parameters,
  Toggle,
  tr,
} from "./ai-controls";
import { preferencesIssue } from "./ai-draft";

const lines = (text: string) =>
  text
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);

export function Preferences(props: { editor: Editor }) {
  const e = props.editor,
    ai = e.ai;
  const p = signal(ai.preferences()),
    section = signal("defaults");
  const fields = signal(p().redactFields.join("\n")),
    keys = signal(p().redactKeys.join("\n"));
  const defaults = () =>
    ai
      .providers()
      .filter((v) => v.enabled)
      .flatMap((v) =>
        v.models
          .filter((m) => m.enabled)
          .map((m) => ({
            value: JSON.stringify([v.id, m.id]),
            title: v.name + " · " + m.name,
            providerId: v.id,
            model: m.id,
          })),
      );
  const selected = () =>
    p().providerId ? JSON.stringify([p().providerId, p().model]) : "none";
  function modelOptions() {
    const options = defaults();
    return [
      { value: "none", title: tr("none") },
      ...options,
      ...(p().providerId && !options.some((o) => o.value === selected())
        ? [{ value: selected(), title: p().model + " · " + tr("unavailable") }]
        : []),
    ];
  }
  function patch(change: Partial<AiPreferences>) {
    if (e.edit()) p.set({ ...p(), ...change });
  }
  function editTemplate(id: string, change: Partial<AiTemplate>) {
    patch({
      templates: p().templates.map((t) =>
        t.id === id ? { ...t, ...change } : t,
      ),
    });
  }
  function save() {
    void e.run(async () => {
      const next = {
        ...p(),
        redactFields: lines(fields()),
        redactKeys: lines(keys()),
      };
      const issue = preferencesIssue(next);
      if (issue) {
        e.error.set(tr(issue));
        return;
      }
      const days = ai.preferences().historyDays;
      if (
        next.historyDays > 0 &&
        (!days || days > next.historyDays) &&
        (!(await confirmAction("historyDays", tr("expiryHint"))) || !e.active())
      )
        return;
      if (e.saved(await ai.savePreferences(next))) p.set(ai.preferences());
    });
  }
  function budget(key: keyof AiBudget) {
    return (
      <Numeric
        name={key}
        value={p().budget[key]}
        required
        change={(n) => patch({ budget: { ...p().budget, [key]: n! } })}
      />
    );
  }
  return (
    <View class="flex-1 min-h-0">
      <View class="flex-row flex-wrap gap-3 p-3 border-b border-border items-center">
        <View class="flex-1">
          <Segments
            id="ai-options"
            value={section()}
            items={items(["defaults", "safety", "templates"])}
            onChange={section.set}
          />
        </View>
        <Action
          testID="ai-save-preferences"
          primary
          label={tr("save")}
          disabled={e.busy()}
          onPress={save}
        />
      </View>
      <Scroll class="flex-1 min-h-0" contentStyle={{ padding: 16, gap: 14 }}>
        <If when={section() === "defaults"}>
          <Option
            name="defaultModel"
            value={selected()}
            options={modelOptions()}
            change={(value) => {
              const choice = defaults().find((c) => c.value === value);
              patch({
                providerId: choice?.providerId ?? "",
                model: choice?.model ?? "",
              });
            }}
          />
          <Hint>{tr("defaultHint")}</Hint>
          <Option
            name="language"
            value={p().language}
            options={[
              { value: "auto", title: tr("auto") },
              { value: "zh", title: "简体中文" },
              { value: "en", title: "English" },
            ]}
            change={(language) => patch({ language })}
          />
          <View class="flex-row flex-wrap gap-4">
            <Toggle
              name="autoTitle"
              value={p().autoTitle}
              change={(autoTitle) => patch({ autoTitle })}
            />
            <Toggle
              name="compact"
              value={p().autoCompact}
              change={(autoCompact) => patch({ autoCompact })}
            />
          </View>
          <Field
            id="ai-instructions"
            compact
            multiline
            label={tr("instructions")}
            value={p().instructions}
            onChange={(instructions) => patch({ instructions })}
          />
          <Heading text={tr("parameters")} />
          <Parameters
            value={p().parameters}
            patch={(change) =>
              patch({ parameters: { ...p().parameters, ...change } })
            }
          />
          <Hint>{tr("parametersHint")}</Hint>
        </If>
        <If when={section() === "safety"}>
          <Heading text={tr("history")} />
          <Numeric
            name="historyDays"
            required
            value={p().historyDays}
            change={(n) => patch({ historyDays: n! })}
          />
          <Hint>{tr("expiryHint")}</Hint>
          <Heading text={tr("budget")} />
          <View class="flex-row gap-3">
            {budget("maxTools")}
            {budget("maxBytes")}
            {budget("scanCount")}
          </View>
          <View class="flex-row gap-3">
            {budget("toolTimeoutMs")}
            {budget("timeoutMs")}
          </View>
          <Heading text={tr("redaction")} />
          <Hint>{tr("redactionHint")}</Hint>
          <Field
            id="ai-fields"
            compact
            multiline
            label={tr("fieldRules")}
            placeholder="*token*"
            value={fields()}
            onChange={(v) => {
              if (e.edit()) fields.set(v);
            }}
          />
          <Field
            id="ai-keys"
            compact
            multiline
            label={tr("keyRules")}
            placeholder="user:*:secret"
            value={keys()}
            onChange={(v) => {
              if (e.edit()) keys.set(v);
            }}
          />
        </If>
        <If when={section() === "templates"}>
          <View class="flex-row items-center justify-between">
            <Heading text={tr("templates")} />
            <Action
              testID="ai-add-template"
              icon="plus"
              label={tr("add")}
              disabled={e.busy()}
              onPress={() =>
                patch({
                  templates: [
                    { id: crypto.randomUUID(), name: "", content: "" },
                    ...p().templates,
                  ],
                })
              }
            />
          </View>
          <Each of={p().templates} key={(t) => t.id}>
            {(t, index) => (
              <View class="gap-3 border-t border-border pt-3">
                <View class="flex-row gap-3 items-end">
                  <Field
                    compact
                    id={`ai-template-name-${index()}`}
                    label={tr("name")}
                    value={t().name}
                    onChange={(name) => editTemplate(t().id, { name })}
                  />
                  <Action
                    label={tr("delete")}
                    icon="trash"
                    disabled={e.busy()}
                    onPress={() =>
                      patch({
                        templates: p().templates.filter((v) => v.id !== t().id),
                      })
                    }
                  />
                </View>
                <Field
                  compact
                  multiline
                  id={`ai-template-body-${index()}`}
                  label={tr("content")}
                  value={t().content}
                  onChange={(content) => editTemplate(t().id, { content })}
                />
              </View>
            )}
          </Each>
        </If>
      </Scroll>
    </View>
  );
}
