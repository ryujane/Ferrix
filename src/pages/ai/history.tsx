import { computed, Scroll, signal, Text, View } from "nsh";
import { Button, Input } from "nsh/base";
import { Action } from "../../components/action";
import { compactInputClass } from "../../components/form-controls";
import { IconButton } from "../../components/icon-button";
import type { AiState } from "../../data/ai/state";
import { p } from "./panel-text";
import { groupHistory } from "./panel-values";

export function History(props: { ai: AiState; back: () => void }) {
  const ai = props.ai;
  const query = signal(""),
    title = signal("");
  const editing = signal<string>(),
    deleting = signal<string>();
  const confirming = signal(false),
    clearing = signal(false);
  async function clearHistory() {
    if (!confirming() || clearing()) return;
    clearing.set(true);
    try {
      if (await ai.clearHistory()) {
        query.set("");
        confirming.set(false);
      }
    } finally {
      clearing.set(false);
    }
  }
  const groups = computed(() => groupHistory(ai.sessions(query().trim())));
  function save(id: string) {
    if (!title().trim()) return;
    ai.rename(id, title().trim());
    editing.set(undefined);
  }
  return (
    <View class="flex-1 min-h-0 p-2 gap-2">
      <If when={!confirming()}>
        <Input
          testID="ai-history-search"
          autoFocus
          class={compactInputClass}
          placeholder={p("searchHistory")}
          accessibilityLabel={p("searchHistory")}
          value={query()}
          onChange={({ value }) => query.set(value)}
        />
        <Scroll class="flex-1 min-h-0" contentClass="gap-2">
          {!groups().length && (
            <Text class="p-3 text-(--text-size-12) text-faint">
              {p(query().trim() ? "noResults" : "emptyHistory")}
            </Text>
          )}
          {groups().map(([group, items]) => (
            <View class="gap-1">
              <Text class="px-2 py-1 text-(--text-size-11) font-semibold text-faint">
                {p(group)}
              </Text>
              {items.map((s) => (
                <View
                  class={`rounded-md p-1 gap-1 ${ai.current()?.id === s.id ? "bg-selected" : "hover:bg-accent"}`}
                >
                  <View class="flex-row items-center min-w-0">
                    <Button
                      testID={`ai-session-${s.id}`}
                      class="flex-1 min-w-0 p-1 gap-1 rounded focus:ring-1 focus:ring-ring"
                      accessibilityLabel={s.title || p("untitled")}
                      onPress={() => {
                        ai.select(s.id);
                        props.back();
                      }}
                    >
                      <Text
                        style={{ numberOfLines: 1 }}
                        class="text-(--text-size-13) font-medium text-foreground"
                      >
                        {s.title || p("untitled")}
                      </Text>
                      <Text
                        style={{ numberOfLines: 1 }}
                        class="text-(--text-size-11) text-faint"
                      >
                        {[
                          ai.run(s.id)?.event
                            ? p("waiting")
                            : ai.run(s.id)
                              ? p("running")
                              : "",
                          s.temporary ? p("ephemeral") : "",
                          s.model,
                          !s.messages.length && (s.draft.trim() || s.draftAttachments.length)
                            ? p("draft")
                            : p("count", { count: s.messages.length }),
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </Text>
                    </Button>
                    <IconButton
                      icon={s.pinned ? "starFilled" : "star"}
                      label={p(s.pinned ? "unpin" : "pin")}
                      size={28}
                      onPress={() => ai.pin(s.id, !s.pinned)}
                    />
                    <IconButton
                      icon="pencil"
                      size={28}
                      label={p("rename")}
                      onPress={() => {
                        deleting.set(undefined);
                        title.set(s.title);
                        editing.set(s.id);
                      }}
                    />
                    <IconButton
                      testID={`ai-history-delete-${s.id}`}
                      icon="trash"
                      size={28}
                      label={p("delete")}
                      disabled={!!ai.run(s.id)}
                      onPress={() => {
                        editing.set(undefined);
                        deleting.set(s.id);
                      }}
                    />
                  </View>
                  <If when={editing() === s.id}>
                    <View class="flex-row items-center gap-1">
                      <Input
                        autoFocus
                        class={`flex-1 ${compactInputClass}`}
                        accessibilityLabel={p("rename")}
                        value={title()}
                        onChange={({ value }) => title.set(value)}
                        onSubmit={() => save(s.id)}
                      />
                      <IconButton
                        label={p("save")}
                        disabled={!title().trim()}
                        icon="check"
                        onPress={() => save(s.id)}
                      />
                      <IconButton
                        label={p("cancel")}
                        icon="close"
                        onPress={() => editing.set(undefined)}
                      />
                    </View>
                  </If>
                  <If when={deleting() === s.id}>
                    <View class="flex-row items-center gap-1">
                      <Text class="flex-1 text-(--text-size-12) text-destructive">
                        {p("confirmDelete")}
                      </Text>
                      <Action
                        compact
                        label={p("cancel")}
                        onPress={() => deleting.set(undefined)}
                      />
                      <Action
                        testID={`ai-history-confirm-${s.id}`}
                        compact
                        primary
                        disabled={!!ai.run(s.id)}
                        label={p("delete")}
                        onPress={() => {
                          ai.remove(s.id);
                          deleting.set(undefined);
                        }}
                      />
                    </View>
                  </If>
                </View>
              ))}
            </View>
          ))}
        </Scroll>
        <Action
          testID="ai-clear-history"
          icon="trash"
          label={p("clearHistory")}
          disabled={!ai.sessions().length}
          onPress={() => {
            editing.set(undefined);
            deleting.set(undefined);
            confirming.set(true);
          }}
        />
      </If>
      <If when={confirming()}>
        <Scroll class="flex-1 min-h-0" contentClass="gap-3 p-3">
          <Text class="text-(--text-size-13)/(--line-height-20) text-foreground">
            {p("confirmHistory")}
          </Text>
          <Action
            testID="ai-clear-history-cancel"
            label={p("cancel")}
            disabled={clearing()}
            onPress={() => confirming.set(false)}
          />
          <Action
            testID="ai-clear-history-confirm"
            label={p("clearHistory")}
            primary
            disabled={clearing()}
            onPress={() => void clearHistory()}
          />
        </Scroll>
      </If>
    </View>
  );
}
