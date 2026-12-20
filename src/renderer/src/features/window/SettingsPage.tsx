import type { AppTextKey } from "@marion/i18n";
import { Button, Store } from "@marion/ui";
import { CONNECTOR_LISTINGS } from "@marion/ui/features/connectors/connector-catalog";
import type { ConnectorId } from "@marion/ui/features/connectors/connectors";
import { waitForSettingRow } from "@marion/ui/features/conversation/agent-setting-links";
import { createEffect, createSignal, For, Show } from "solid-js";
import { useI18n } from "../../i18n-context";
import { swapView } from "../../view-swap";
import { useAuth } from "../account/account-context";
import { useConnectors } from "../connectors/connectors-context";
import { useServerSettings } from "../servers/server-settings";
import { useServers } from "../servers/servers-context";
import { useSettings } from "../settings/settings-context";
import { useSettingsSearch } from "../settings/settings-search";
import {
  rankSettingsSearch,
  type SettingsSearchEntry,
  settingsSearchIcon,
  settingsSearchPlace,
  settingsSearchTitle,
} from "../settings/settings-search-index";
import { navItem } from "../settings/settings-tabs";
import { PersonalSettingsLink, SettingsPageFrame, SettingsSearchField } from "./SettingsPageFrame";
import { type SettingsKind, useWindowPage } from "./window-page-context";

type MarketplaceRow = { app: ConnectorId | null; titleKey: AppTextKey; descriptionKey?: AppTextKey };

const MARKETPLACE_APPS_ROW: MarketplaceRow = { app: null, titleKey: "app.settingsPage.marketplaceApps" };

type SearchResult = { kind: "settings"; entry: SettingsSearchEntry } | { kind: "marketplace"; row: MarketplaceRow };

const RESULT_LIMIT = 12;

export function SettingsPage(props: { kind: SettingsKind }) {
  const i18n = useI18n();
  const windowPage = useWindowPage();
  const settings = useSettings();
  const serverSettings = useServerSettings();
  const connectors = useConnectors();
  const search = useSettingsSearch();
  const { activeServer } = useServers();
  const { owner } = useAuth();
  const [query, setQuery] = createSignal("");
  const text = (key: AppTextKey) => i18n.t(key);
  const marketplaceRows = (): MarketplaceRow[] =>
    activeServer()
      ? [
          MARKETPLACE_APPS_ROW,
          ...connectors.active.available().map(
            ({ id }): MarketplaceRow => ({
              app: id,
              titleKey: CONNECTOR_LISTINGS[id].title,
              descriptionKey: CONNECTOR_LISTINGS[id].tagline,
            }),
          ),
        ]
      : [];
  const results = (): SearchResult[] | null => {
    const needle = query().trim();
    if (!needle) return null;
    const lower = needle.toLocaleLowerCase();
    const found: SearchResult[] = rankSettingsSearch(needle, search.entries(), text).map((entry) => ({
      kind: "settings",
      entry,
    }));
    const apps = marketplaceRows()
      .filter((row) =>
        [row.titleKey, row.descriptionKey].some((key) => key && text(key).toLocaleLowerCase().includes(lower)),
      )
      .map((row): SearchResult => ({ kind: "marketplace", row }));
    return [...found, ...apps].slice(0, RESULT_LIMIT);
  };
  const resultStatus = () => {
    const rows = results();
    if (!rows) return "";
    return rows.length > 0
      ? i18n.t("app.settingsPage.resultCount", { count: rows.length })
      : i18n.t("app.settingsPage.noResults");
  };
  const [contentElement, setContentElement] = createSignal<HTMLElement | undefined>();

  const openResult = (result: SearchResult, trigger: HTMLElement | null) => {
    setQuery("");
    if (result.kind === "marketplace") {
      settings.setPendingPluginConnect(false);
      settings.setPendingPluginSlug(result.row.app);
      settings.setSkillsMarketplaceOpen(true);
      return;
    }
    search.open(result.entry, trigger);
  };

  const markRow = (root: HTMLElement, tab: string, anchor: AppTextKey): boolean => {
    const selector: string = `.settings-modal-tab-panel[data-tab="${tab}"] [data-settings-row="${anchor}"]`;
    const found = root.querySelector(selector);
    const target = found?.closest(".settings-modal-card > *") ?? found;
    if (!(target instanceof HTMLElement)) return false;
    for (const marked of root.querySelectorAll("[data-search-match]")) marked.removeAttribute("data-search-match");
    target.setAttribute("data-search-match", "");
    target.scrollIntoView({ block: "center" });
    target.querySelector<HTMLElement>("button, input, select, [tabindex]")?.focus({ preventScroll: true });
    return true;
  };

  let handledRowNonce = 0;
  createEffect(
    () => ({
      request: props.kind === "personal" ? settings.appSettingRowRequest() : undefined,
      root: contentElement(),
    }),
    ({ request, root }) => {
      if (!request || !root || request.nonce === handledRowNonce) return;
      handledRowNonce = request.nonce;
      if (markRow(root, request.tab, request.anchor)) return;
      return waitForSettingRow(root, () => markRow(root, request.tab, request.anchor));
    },
  );

  let handledServerRowNonce = 0;
  createEffect(
    () => ({
      focus: props.kind === "server" ? serverSettings.serverSettingFocus() : undefined,
      root: contentElement(),
    }),
    ({ focus, root }) => {
      if (!focus || !root || focus.nonce === handledServerRowNonce) return;
      handledServerRowNonce = focus.nonce;
      const anchor = focus.anchor;
      if (!anchor) return;
      if (markRow(root, focus.section, anchor)) return;
      return waitForSettingRow(root, () => markRow(root, focus.section, anchor));
    },
  );

  const resultPlace = (result: SearchResult): { icon: typeof Store; label: string } =>
    result.kind === "marketplace"
      ? { icon: Store, label: i18n.t("marketplace.title") }
      : { icon: settingsSearchIcon(result.entry), label: settingsSearchPlace(result.entry, i18n.t) };

  const resultTitle = (result: SearchResult): string => {
    if (result.kind === "marketplace") return i18n.t(result.row.titleKey);
    const target = result.entry.target;
    if (target.kind === "app" && !target.anchor) return i18n.t(navItem(target.tab).descriptionKey);
    return settingsSearchTitle(result.entry, text);
  };

  const close = () => swapView(windowPage.showAgents, "page");

  return (
    <SettingsPageFrame
      heading={
        <h1 class="settings-page-title" tabindex={-1}>
          {i18n.t(props.kind === "personal" ? "app.settingsPage.title" : "settings.tab.agentsAndData.title")}
        </h1>
      }
      sectionsHidden={results() !== null}
      footer={
        <Show when={props.kind === "server"}>
          <PersonalSettingsLink
            account={owner()}
            onOpen={() => settings.openAppSettings(serverSettings.serverSettingsRestoreTarget())}
          />
        </Show>
      }
      onMounts={(mounts) => {
        setContentElement(mounts?.content);
        windowPage.setSettingsMounts(mounts);
      }}
      onEscape={() => {
        if (query()) setQuery("");
        else close();
      }}
      onClose={close}
    >
      <SettingsSearchField
        value={query()}
        onInput={setQuery}
        onEnter={() => {
          const top = results()?.[0];
          if (top) openResult(top, null);
        }}
      />
      <span class="sr-only" role="status">
        {resultStatus()}
      </span>
      <Show when={results()}>
        {(rows) => (
          <Show
            when={rows().length > 0}
            fallback={<p class="settings-page-empty">{i18n.t("app.settingsPage.noResults")}</p>}
          >
            <ul class="settings-page-results" aria-label={i18n.t("app.settingsPage.results")}>
              <For each={rows()}>
                {(result) => {
                  const place = () => resultPlace(result);
                  const PlaceIcon = place().icon;
                  return (
                    <li>
                      <Button
                        variant="ghost"
                        type="button"
                        class="settings-page-result"
                        onClick={(event) => openResult(result, event.currentTarget)}
                      >
                        <span class="settings-page-result-section">
                          <PlaceIcon aria-hidden="true" />
                          {place().label}
                        </span>
                        <span class="settings-page-result-title">{resultTitle(result)}</span>
                      </Button>
                    </li>
                  );
                }}
              </For>
            </ul>
          </Show>
        )}
      </Show>
    </SettingsPageFrame>
  );
}
