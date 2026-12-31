import { effect, keymap, signal, Storage, View, windowSize, type JSX } from "nsh";
import { t } from "./i18n";

const storageKey = "ferrix.ai.panelWidth";
const defaultWidth = 400;
const minimumWidth = 320;

export function aiDockLayout(viewport: number, preferred: number) {
  // When even the minimum won't fit in 60%, keep the overlay usable.
  const max = Math.min(viewport, Math.max(minimumWidth, Math.floor(viewport * 0.6)));
  return {
    width: Math.min(max, Math.max(minimumWidth, Math.round(preferred))),
    overlay: viewport < 1000,
  };
}

export function createAiDock(shortcut: () => string, onError: () => void) {
  const visible = signal(false);
  const focused = signal(false);
  const preferred = signal(defaultWidth);
  const layout = () => aiDockLayout(windowSize().width, preferred());
  let resized = false;
  let write = Promise.resolve();

  function close() {
    focused.set(false);
    visible.set(false);
  }
  const open = () => visible.set(true);
  const toggle = () => visible() ? close() : open();
  effect(() => keymap.bind(shortcut(), toggle, { when: "always", overFocused: true }));

  void Storage.getItem(storageKey).then((text) => {
    const width = Number(text);
    if (!resized && Number.isSafeInteger(width) && width >= minimumWidth)
      preferred.set(width);
  }).catch(onError);

  return {
    visible,
    focused,
    close,
    open,
    toggle,
    layout,
    resize(width: number) {
      resized = true;
      preferred.set(aiDockLayout(windowSize().width, width).width);
    },
    save() {
      const text = String(preferred());
      write = write.then(() => Storage.setItem(storageKey, text)).catch(onError);
    },
    flush: () => write,
  };
}

export function AiDock(props: {
  dock: ReturnType<typeof createAiDock>;
  children: JSX.Element;
}) {
  const dock = props.dock;
  const dragging = signal(false);
  let start: { x: number; width: number } | undefined;
  function move(x: number) {
    if (!start) return;
    const delta = start.x - x;
    if (!dragging() && Math.abs(delta) < 2) return;
    dragging.set(true);
    dock.resize(start.width + delta);
  }
  function finish() {
    start = undefined;
    if (dragging()) dock.save();
    dragging.set(false);
  }
  return (
    <View
      testID="ai-dock"
      onFocusIn={() => dock.focused.set(dock.visible())}
      onFocusOut={() => dock.focused.set(false)}
      class={`min-h-0 shrink-0 rounded-t-xl rounded-bl-xl overflow-hidden bg-workspace ${dock.visible() ? "flex" : "hidden"} ${dock.layout().overlay ? "absolute top-0 bottom-0 right-0 z-10 shadow-xl" : "relative"}`}
      style={{ width: dock.layout().width }}
    >
      {props.children}
      <View
        testID="ai-resize"
        role="splitter"
        accessibilityLabel={t("ai.shell.resize")}
        focusable={false}
        class="absolute inset-y-0 left-0 w-2 cursor-col-resize group"
        onStartShouldSetResponder={() => true}
        onResponderGrant={({ pageX }) => {
          start = { x: pageX, width: dock.layout().width };
          return true;
        }}
        onResponderMove={({ pageX }) => move(pageX)}
        onResponderRelease={({ pageX }) => {
          move(pageX);
          finish();
        }}
        onResponderTerminationRequest={() => false}
        onResponderTerminate={finish}
      >
        <View class={`h-full w-px group-hover:bg-primary ${dragging() ? "bg-primary" : "bg-border"}`} />
      </View>
    </View>
  );
}
