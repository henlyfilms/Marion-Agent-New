import {
  type AppSignatureKind,
  type LocalSignerState,
  type LocalSigningFailure,
  type LocalSigningStatus,
  type LocalSigningStep,
  MAC_HEALTH_FOLDERS,
  type MacHealthAutomationApp,
  type MacHealthCapability,
  type MacHealthFolder,
  type MacHealthReason,
  type MacHealthState,
  type MacHealthTarget,
  type MacPermissionCheck,
  type MacPermissionHealth,
} from "@marion/contracts/ipc";
import { isOneOf } from "@marion/contracts/runtime-values";
import type { AppTextKey } from "@marion/i18n";
import { Badge, Button, Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@marion/ui";
import { For, Show } from "solid-js";
import { useText } from "../../text";

const CAPABILITY_NAME = {
  "full-disk-access": "settings.macHealth.capability.fullDiskAccess",
  "files-and-folders": "settings.macHealth.capability.filesAndFolders",
  "removable-volumes": "settings.macHealth.capability.removableVolumes",
  accessibility: "settings.macHealth.capability.accessibility",
  "screen-recording": "settings.macHealth.capability.screenRecording",
  automation: "settings.macHealth.capability.automation",
} as const satisfies Record<MacHealthCapability, AppTextKey>;

const APP_NAME = {
  finder: "settings.macHealth.app.finder",
  "system-events": "settings.macHealth.app.systemEvents",
  terminal: "settings.macHealth.app.terminal",
  "davinci-resolve": "settings.macHealth.app.davinciResolve",
  calendar: "marketplace.app.automation.app.calendar",
  contacts: "marketplace.app.automation.app.contacts",
  mail: "marketplace.app.automation.app.mail",
  notes: "marketplace.app.automation.app.notes",
  reminders: "marketplace.app.automation.app.reminders",
  messages: "marketplace.app.automation.app.messages",
  safari: "marketplace.app.automation.app.safari",
} as const satisfies Record<MacHealthAutomationApp, AppTextKey>;

const FOLDER_NAME = {
  desktop: "settings.macHealth.folder.desktop",
  documents: "settings.macHealth.folder.documents",
  downloads: "settings.macHealth.folder.downloads",
} as const satisfies Record<MacHealthFolder, AppTextKey>;

const STATE_LABEL = {
  granted: "settings.macHealth.state.granted",
  denied: "settings.macHealth.state.denied",
  "not-asked": "settings.macHealth.state.notAsked",
  "not-installed": "settings.macHealth.state.notInstalled",
  "not-running": "settings.macHealth.state.notRunning",
  "not-tested": "settings.macHealth.state.notTested",
  failed: "settings.macHealth.state.failed",
} as const satisfies Record<MacHealthState, AppTextKey>;

const STATE_BADGE = {
  granted: "success-light",
  denied: "destructive-light",
  "not-asked": "warning-light",
  "not-installed": "secondary",
  "not-running": "secondary",
  "not-tested": "secondary",
  failed: "destructive-outline",
} as const satisfies Record<MacHealthState, string>;

const REASON_TEXT = {
  "probe-ok": "settings.macHealth.reason.probeOk",
  "probe-not-permitted": "settings.macHealth.reason.probeNotPermitted",
  "probe-error": "settings.macHealth.reason.probeError",
  "probe-timeout": "settings.macHealth.reason.probeTimeout",
  "macos-reports-denied": "settings.macHealth.reason.macosReportsDenied",
  "macos-not-asked": "settings.macHealth.reason.macosNotAsked",
  "screen-recording-off": "settings.macHealth.reason.screenRecordingOff",
  "no-volumes": "settings.macHealth.reason.noVolumes",
  "app-not-installed": "settings.macHealth.reason.appNotInstalled",
  "app-not-running": "settings.macHealth.reason.appNotRunning",
  "apple-event-ok": "settings.macHealth.reason.appleEventOk",
  "apple-event-failed": "settings.macHealth.reason.appleEventFailed",
  "unsupported-platform": "settings.macHealth.reason.unsupportedPlatform",
} as const satisfies Record<MacHealthReason, AppTextKey>;

const SIGNER_TEXT = {
  ready: "settings.localSigning.signer.ready",
  untrusted: "settings.localSigning.signer.untrusted",
  missing: "settings.localSigning.signer.missing",
  unknown: "settings.localSigning.signer.unknown",
} as const satisfies Record<LocalSignerState, AppTextKey>;

const APP_SIGNATURE_TEXT = {
  "local-signer": "settings.localSigning.app.localSigner",
  "developer-id": "settings.localSigning.app.developerId",
  "ad-hoc": "settings.localSigning.app.adHoc",
  other: "settings.localSigning.app.other",
  unsigned: "settings.localSigning.app.unsigned",
  unknown: "settings.localSigning.app.unknown",
} as const satisfies Record<AppSignatureKind, AppTextKey>;

const STEP_TEXT = {
  starting: "settings.localSigning.step.starting",
  trusting: "settings.localSigning.step.trusting",
  "key-access": "settings.localSigning.step.keyAccess",
  finishing: "settings.localSigning.step.finishing",
} as const satisfies Record<LocalSigningStep, AppTextKey>;

const FAILURE_TEXT = {
  "unsupported-platform": "settings.localSigning.failure.unsupportedPlatform",
  "script-missing": "settings.localSigning.failure.scriptMissing",
  "duplicate-certificate": "settings.localSigning.failure.duplicateCertificate",
  "trust-declined": "settings.localSigning.failure.trustDeclined",
  "timed-out": "settings.localSigning.failure.timedOut",
  failed: "settings.localSigning.failure.failed",
} as const satisfies Record<LocalSigningFailure, AppTextKey>;

export function macHealthTargetKey(target: MacHealthTarget): string {
  return target.app ? `${target.capability}:${target.app}` : target.capability;
}

function canAskMacOS(check: Pick<MacPermissionCheck, "capability" | "app" | "state" | "details">): boolean {
  if (check.capability === "full-disk-access") return false;
  if (check.capability === "accessibility" || check.capability === "screen-recording")
    return check.state === "denied" || check.state === "not-asked";
  if (check.state === "not-running") return check.app !== "davinci-resolve";
  return check.state === "not-asked" || check.details.some((detail) => detail.state === "not-asked");
}

export interface MacPermissionsHealthRowsProps {
  health: MacPermissionHealth | null;
  checking: boolean;
  failed: boolean;
  asking: string | null;
  onCheck: () => void;
  onAsk: (target: MacHealthTarget) => void;
  onOpenSettings: (capability: MacHealthCapability) => void;
}

function StateBadge(props: { state: MacHealthState }) {
  const { t } = useText();
  return <Badge variant={STATE_BADGE[props.state]}>{t(STATE_LABEL[props.state])}</Badge>;
}

export function MacPermissionsHealthRows(props: MacPermissionsHealthRowsProps) {
  const { t, format } = useText();
  const checks = () => props.health?.checks ?? [];
  const general = () => checks().filter((check) => check.capability !== "automation");
  const automation = () => checks().filter((check) => check.capability === "automation");
  const capabilityName = (capability: MacHealthCapability) => t(CAPABILITY_NAME[capability]);
  const appName = (check: MacPermissionCheck) => (check.app ? t(APP_NAME[check.app]) : "");
  const detailName = (check: MacPermissionCheck, name: string) => {
    if (check.capability !== "files-and-folders") return name;
    return isOneOf(MAC_HEALTH_FOLDERS, name) ? t(FOLDER_NAME[name]) : name;
  };
  const summary = () => {
    if (props.checking) return t("settings.macHealth.checking");
    if (props.failed) return t("settings.macHealth.failed");
    const health = props.health;
    if (!health) return t("settings.macHealth.notChecked");
    return t("settings.macHealth.checkedAt", {
      time: format.date(new Date(health.checkedAt), { timeStyle: "medium" }),
    });
  };
  const askButton = (check: MacPermissionCheck, label: string) => (
    <Show when={canAskMacOS(check)}>
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={props.asking !== null}
        aria-label={t("settings.macHealth.askFor", { name: label })}
        onClick={() => props.onAsk({ capability: check.capability, app: check.app })}
      >
        {props.asking === macHealthTargetKey(check) ? t("settings.macHealth.asking") : t("settings.macHealth.ask")}
      </Button>
    </Show>
  );
  const settingsButton = (capability: MacHealthCapability) => (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      aria-label={t("settings.macHealth.openSettingsFor", { name: capabilityName(capability) })}
      onClick={() => props.onOpenSettings(capability)}
    >
      {t("settings.macHealth.openSettings")}
    </Button>
  );

  return (
    <>
      <Item class="settings-modal-row" data-settings-row="settings.macHealth.title">
        <ItemContent>
          <ItemTitle>{t("settings.macHealth.title")}</ItemTitle>
          <ItemDescription role="status">{summary()}</ItemDescription>
        </ItemContent>
        <ItemActions>
          <Button type="button" size="sm" variant="outline" disabled={props.checking} onClick={() => props.onCheck()}>
            {t("settings.macHealth.checkAgain")}
          </Button>
        </ItemActions>
      </Item>
      <For each={general()} keyed={macHealthTargetKey}>
        {(check) => (
          <Item class="settings-modal-row mac-health-row">
            <ItemContent>
              <ItemTitle>{capabilityName(check().capability)}</ItemTitle>
              <ItemDescription>{t(REASON_TEXT[check().reason])}</ItemDescription>
              <Show when={check().details.length > 0}>
                <ul class="mac-health-details">
                  <For each={check().details} keyed={false}>
                    {(detail) => (
                      <li class="mac-health-detail">
                        <span class="mac-health-detail-name">{detailName(check(), detail().name)}</span>
                        <StateBadge state={detail().state} />
                      </li>
                    )}
                  </For>
                </ul>
              </Show>
            </ItemContent>
            <ItemActions>
              <StateBadge state={check().state} />
              {askButton(check(), capabilityName(check().capability))}
              {settingsButton(check().capability)}
            </ItemActions>
          </Item>
        )}
      </For>
      <Show when={automation().length > 0}>
        <Item class="settings-modal-row mac-health-row">
          <ItemContent>
            <ItemTitle>{capabilityName("automation")}</ItemTitle>
            <Show when={automation().some((check) => check.state === "not-running")}>
              <ItemDescription>{t("settings.macHealth.reason.appNotRunning")}</ItemDescription>
            </Show>
            <ul class="mac-health-apps">
              <For each={automation()} keyed={macHealthTargetKey}>
                {(check) => (
                  <li class="mac-health-app">
                    <span class="mac-health-app-name">
                      {check().appVersion
                        ? t("settings.macHealth.appVersion", {
                            app: appName(check()),
                            version: check().appVersion ?? "",
                          })
                        : appName(check())}
                    </span>
                    <StateBadge state={check().state} />
                    <Show when={check().state !== "not-running"}>
                      <span class="mac-health-app-reason">{t(REASON_TEXT[check().reason])}</span>
                    </Show>
                    {askButton(check(), appName(check()))}
                  </li>
                )}
              </For>
            </ul>
          </ItemContent>
          <ItemActions>{settingsButton("automation")}</ItemActions>
        </Item>
      </Show>
    </>
  );
}

export interface LocalSigningRowProps {
  status: LocalSigningStatus | null;
  step: LocalSigningStep | null;
  busy: boolean;
  failure: LocalSigningFailure | null;
  done: boolean;
  loadFailed: boolean;
  onSetUp: () => void;
}

export function LocalSigningRow(props: LocalSigningRowProps) {
  const { t } = useText();
  const description = () => {
    if (props.busy) return t(STEP_TEXT[props.step ?? "starting"]);
    const status = props.status;
    if (!status) return t(props.loadFailed ? "settings.localSigning.signer.unknown" : "settings.localSigning.loading");
    return `${t(SIGNER_TEXT[status.signer])} ${t(APP_SIGNATURE_TEXT[status.appSignature])}`;
  };
  const showButton = () => props.status?.canSetUp === true && props.status.signer !== "ready";
  return (
    <Item class="settings-modal-row" data-settings-row="settings.localSigning.title">
      <ItemContent>
        <ItemTitle>{t("settings.localSigning.title")}</ItemTitle>
        <ItemDescription role="status">{description()}</ItemDescription>
        <Show when={!props.busy && props.failure}>
          {(failure) => <ItemDescription class="mac-health-error">{t(FAILURE_TEXT[failure()])}</ItemDescription>}
        </Show>
        <Show when={!props.busy && props.done && !props.failure}>
          <ItemDescription>{t("settings.localSigning.done")}</ItemDescription>
        </Show>
      </ItemContent>
      <ItemActions>
        <Show when={props.status?.signer === "ready"}>
          <Badge variant="success-light">{t("settings.localSigning.ready")}</Badge>
        </Show>
        <Show when={showButton()}>
          <Button type="button" size="sm" variant="outline" disabled={props.busy} onClick={() => props.onSetUp()}>
            {props.status?.signer === "untrusted"
              ? t("settings.localSigning.repair")
              : t("settings.localSigning.setUp")}
          </Button>
        </Show>
      </ItemActions>
    </Item>
  );
}
