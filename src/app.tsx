import { cleanup, effect, keymap, platform, signal, Text, untracked, View } from "nsh";
import { createNavStack, NavPage, NavStack } from "nsh/base";
import { Application as DesktopApplication, currentWindow, isAvailable } from "nsh/desktop";
import { AiDock, createAiDock } from "./ai-dock";
import { createAiContext } from "./data/ai/context";
import { createAiState } from "./data/ai/state";
import { AiPanel } from "./pages/ai/panel";
import { TitleBar } from "./components/title-bar";
import { Nav, type NavigationId } from "./components/nav";
import { createLanguageSettings, interfaceLanguage, t } from "./i18n";
import { createPreferences } from "./data/preferences";
import { createAppUpdates } from "./data/app-updates";
import { createWorkspaceHistory } from "./data/workspace-history";
import { SettingsPage, type SettingsTarget } from "./pages/settings/settings-page";
import { AiSettingsDialog } from "./pages/settings/ai-settings";
import { HelpPage } from "./pages/help/help-page";
import { createCredentialSettings } from "./data/credential-settings";
import { createConnectionHub } from "./data/connections/connection-state";
import { ConnectionHubPage } from "./pages/connections/connection-hub-page";
import {
  ConnectedWorkspace,
  type WorkspaceKeyTarget,
} from "./pages/workspace/connected-workspace";
import { ToastProvider, useToast } from "./components/toast";
import { Action } from "./components/action";
import { Modal } from "./components/modal";
import { UpdatePrompt } from "./components/update-prompt";
import { PubSubPage } from "./pages/pubsub/pubsub-page";
import { MonitoringPage } from "./pages/monitoring/monitoring-page";

export function App() {
  return (
    <ToastProvider>
      <Application />
    </ToastProvider>
  );
}

function Application() {
  const language = createLanguageSettings();
  const preferences = createPreferences();
  const toast = useToast();
  const updates = createAppUpdates(requestUpdateInstall);
  const history = createWorkspaceHistory(() =>
    toast.error(t("settings.workspaceHistoryError")),
  );
  const connections = createConnectionHub();
  const credentials = createCredentialSettings(connections.credentialsChanged);
  const navigation = createNavStack<NavigationId>(["connections"]);
  const pubsubVisited = signal(false);
  const monitoringVisited = signal(false);
  const keyTarget = signal<WorkspaceKeyTarget>();
  const settingsTarget = signal<SettingsTarget>();
  const chatSettings = signal(false);
  const dock = createAiDock(
    () => preferences.value().aiShortcuts.toggle,
    () => toast.error(t("ai.shell.widthError")),
  );
  const ai = createAiState({
    hub: connections,
    credentials,
    language: () => interfaceLanguage(language.preference()),
    openPanel: dock.open,
  });
  const context = createAiContext({
    ai,
    hub: connections,
    openKey,
    openConsole: () => {
      if (dock.layout().overlay) dock.close();
      navigate("console");
    },
    error: (message) => toast.error(message),
  });
  effect(() => {
    if (dock.visible() && !ai.loading()) untracked(() => ai.ensure());
  });
  function openKey(connectionId: string, database: number, key: Uint8Array) {
    const live = connections.live().find((item) => item.id === connectionId);
    if (!live || live.session.getInfo().closed) return;
    connections.activeId.set(connectionId);
    keyTarget.set({ session: live.session, database, key });
    if (dock.layout().overlay) dock.close();
    navigate("keys");
  }
  function openSettings(target: SettingsTarget) {
    dock.close();
    settingsTarget.set(target);
    navigate("settings");
  }
  const quitConfirm = signal<"quit" | "update">();
  const page = () => navigation.routes()[0];
  function navigate(next: NavigationId) {
    if (page() === next) return;
    if (next === "pubsub") pubsubVisited.set(true);
    if (next === "overview") monitoringVisited.set(true);
    navigation.replace(next);
  }
  let startupHandled = false;
  effect(() => {
    if (startupHandled || !history.ready() || preferences.loading()) return;
    if (
      !preferences.value().autoReconnect ||
      connections.activeId() ||
      connections.connecting().length
    ) {
      startupHandled = true;
      return;
    }
    if (!credentials.available() || credentials.busy() || !connections.available()) return;
    const status = credentials.status();
    if (status.provider === "keepass" && !status.keepassUnlocked) return;
    startupHandled = true;
    const last = connections.data().connections.find(
      (item) => item.id === history.lastConnection(),
    );
    if (last) {
      const stillWanted = () => !connections.activeId() &&
        connections.connecting().every((id) => id === last.id);
      void connections.connect(last, stillWanted).then((connected) => {
        if (connected && page() === "connections" && connections.activeId() === last.id)
          navigate("keys");
      });
    }
  });
  let usedConnection = false;
  effect(() => {
    if (!history.ready()) return;
    const active = connections.activeId();
    if (active !== undefined) usedConnection = true;
    if (usedConnection) history.setLastConnection(active);
    if (!preferences.loading() && !preferences.value().restoreTabs)
      history.clearWorkspaces();
  });
  const operations = new Set<() => boolean>();
  function registerOperation(running: () => boolean) {
    operations.add(running);
    return () => { operations.delete(running); };
  }
  registerOperation(() => ai.running() > 0 || ai.pending() > 0);
  let quitting = false;
  async function flush() {
    // An update can fail to install. Flush again on the next quit attempt.
    await Promise.allSettled([history.flush(), ai.shutdown(), dock.flush()]);
  }
  const needsExitConfirmation = () =>
    preferences.value().confirmExit && [...operations].some((running) => running());
  function quit() {
    if (quitting) return;
    quitting = true;
    quitConfirm.set(undefined);
    void flush().finally(() => DesktopApplication.quit());
  }
  function cancelQuit() {
    quitConfirm.set(undefined);
    DesktopApplication.cancelQuitRequest();
  }
  function acceptQuit() {
    const reason = quitConfirm();
    quitConfirm.set(undefined);
    if (reason === "update") void updates.install(flush);
    else if (reason === "quit") quit();
  }
  function requestQuit() {
    if (quitConfirm() === "update" || updates.state().phase === "installing") {
      DesktopApplication.cancelQuitRequest();
      return;
    }
    if (needsExitConfirmation()) quitConfirm.set("quit");
    else quit();
  }
  function requestUpdateInstall() {
    if (quitting || quitConfirm()) return;
    if (needsExitConfirmation()) quitConfirm.set("update");
    else void updates.install(flush);
  }
  if (isAvailable) {
    cleanup(DesktopApplication.on("quitRequest", requestQuit));
    if (platform.os === "macos") {
      DesktopApplication.setQuitRequestOptions({ mainWindowClose: true });
    } else if (platform.os === "linux" || platform.os === "windows") {
      const window = currentWindow();
      window.set({ closeOnPress: false });
      cleanup(window.on("closePress", requestQuit));
      cleanup(() => window.set({ closeOnPress: true }));
    }
    cleanup(DesktopApplication.on("quit", () => {
      if (!quitting) return flush();
    }));
  }
  keymap.bind("mod+,", () => navigate("settings"));
  return (
    <View class="flex-1 bg-chrome font-sans text-(--text-size-14)">
      <TitleBar
        aiOpen={dock.visible()}
        aiRunning={ai.running()}
        aiPending={ai.pending()}
        aiShortcut={preferences.value().aiShortcuts.toggle}
        onToggleAi={dock.toggle}
        onThemeChange={(theme) => {
          void preferences.setTheme(theme);
        }}
      />
      <View class="relative flex-1 min-h-0 flex-row">
        <Nav selected={page()} onSelect={navigate} />
        <View
          testID="main-content"
          class="flex-1 min-w-0 min-h-0 rounded-t-xl rounded-bl-xl overflow-hidden bg-workspace"
        >
          <View
            class={`flex-1 min-w-0 min-h-0 ${page() === "keys" || page() === "console" ? "flex" : "hidden"}`}
          >
            <ConnectedWorkspace
              context={context}
              shortcutsEnabled={!dock.focused()}
              hub={connections}
              preferences={preferences.value}
              preferencesReady={() => !preferences.loading()}
              history={history}
              registerOperation={registerOperation}
              active={page() === "keys" || page() === "console"}
              showConsole={page() === "console" ? true : undefined}
              consoleFullscreen={page() === "console"}
              onConsoleChange={(show) => {
                if (!show && page() === "console") navigate("keys");
              }}
              onConnections={() => navigate("connections")}
              keyTarget={keyTarget()}
              onKeyTargetHandled={(target) => {
                if (keyTarget() === target) keyTarget.set(undefined);
              }}
            />
          </View>
          {pubsubVisited() && (
            <View
              class={`flex-1 min-w-0 min-h-0 ${page() === "pubsub" ? "flex" : "hidden"}`}
            >
              <PubSubPage
                hub={connections}
                active={page() === "pubsub" && !dock.focused()}
                onConnections={() => navigate("connections")}
              />
            </View>
          )}
          {monitoringVisited() && (
            <View
              class={`flex-1 min-w-0 min-h-0 ${page() === "overview" ? "flex" : "hidden"}`}
            >
              <MonitoringPage
                context={context}
                hub={connections}
                active={page() === "overview"}
                onConnections={() => navigate("connections")}
                onOpenKey={openKey}
              />
            </View>
          )}
          <NavStack
            state={navigation}
            testID="page-content"
            class={`flex-1 min-w-0 min-h-0 ${page() === "keys" || page() === "console" || page() === "pubsub" || page() === "overview" ? "hidden" : "flex"}`}
          >
            {(route) => (
              <NavPage
                title={t(`navigation.${route}`)}
                headerVisible={false}
                animation="none"
                class="flex-1 min-w-0 min-h-0 bg-workspace"
              >
                {route === "connections" ? (
                  <ConnectionHubPage
                    context={context}
                    shortcutsEnabled={!dock.focused()}
                    hub={connections}
                    onOpenWorkspace={() => navigate("keys")}
                  />
                ) : route === "keys" ||
                  route === "console" ||
                  route === "pubsub" ||
                  route === "overview" ? null : route === "settings" ? (
                  <SettingsPage
                    ai={ai}
                    requestedCategory={settingsTarget()}
                    onCategoryRequestHandled={() => settingsTarget.set(undefined)}
                    shortcutsEnabled={!dock.focused()}
                    preferences={preferences}
                    language={language}
                    credentials={credentials}
                  />
                ) : route === "help" ? (
                  <HelpPage updates={updates} />
                ) : (
                  <View class="flex-1 p-4">
                    <Text class="text-foreground">{t("app.hello")}</Text>
                  </View>
                )}
              </NavPage>
            )}
          </NavStack>
        </View>
        <AiDock dock={dock}>
          <AiPanel
            ai={ai}
            context={context}
            visible={dock.visible()}
            shortcuts={preferences.value().aiShortcuts}
            onClose={dock.close}
            onSettings={() => openSettings("ai")}
            onChatSettings={() => chatSettings.set(true)}
            onUnlock={() => openSettings("credentials")}
            onOpenKey={context.onOpenKey}
            onInsertCommand={context.onInsertCommand}
            onOpenConsole={context.onOpenConsole}
          />
        </AiDock>
      </View>
      <If when={chatSettings()}>
        <AiSettingsDialog
          ai={ai}
          onClose={() => chatSettings.set(false)}
          onUnlock={() => openSettings("credentials")}
        />
      </If>
      <If when={updates.promptOpen() && !quitConfirm()}>
        <UpdatePrompt updates={updates} />
      </If>
      <If when={quitConfirm()}>
        <Modal
          id="quit-confirm"
          title={t("settings.quitTitle")}
          description={t(quitConfirm() === "update" ? "updates.restartDescription" : "settings.quitDescription")}
          width={460}
          height={174}
          alert
          onClose={cancelQuit}
        >
          <View class="flex-1 flex-row items-end justify-end gap-2 px-8 pb-5">
            <Action testID="quit-cancel" label={t("settings.cancel")} onPress={cancelQuit} />
            <Action
              testID="quit-accept"
              label={t(quitConfirm() === "update" ? "updates.restart" : "settings.quitConfirm")}
              primary
              onPress={acceptQuit}
            />
          </View>
        </Modal>
      </If>
    </View>
  );
}
