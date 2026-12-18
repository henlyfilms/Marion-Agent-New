import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { MarionDesktopApi } from "@marion/contracts/ipc";
import { en } from "@marion/i18n";
import { createMarionLogger } from "@marion/logging";
import type { Page } from "playwright-core";
import { assertMutationAllowed, connectToDevApp } from "./dev-automation/cdp-client";
import { readDevInstanceRecords } from "./dev-automation/instance-registry";
import {
  arrowThroughSettingsTabs,
  focusStaysInSimpleSettings,
  navSurvivesUpdate,
  openMenuGeometry,
  pressActiveSettingsTab,
  pressSettingsTab,
  type SwitchVerdict,
  settingsTabKeys,
  simpleSettingsDialog,
} from "./settings-tab-switch-checks";

declare global {
  interface Window {
    marion: MarionDesktopApi;
  }
}

type Mode = "advanced" | "simple";

interface ModeReport {
  mode: Mode;
  reducedMotion: boolean;
  firstSwitch: SwitchVerdict | null;
  switches: SwitchVerdict[];
  repress: string[];
  arrows: { landedOn: string | null; mountedOnTheWay: string[]; activated: string | null } | null;
  update: { sameNodes: boolean; focusKept: boolean } | null;
  serverSwitches: SwitchVerdict[];
  simpleDialog: SimpleDialogReport | null;
  problems: string[];
}

const LABEL = process.argv.find((arg) => arg.startsWith("--label="))?.slice("--label=".length) ?? "run";
const OUT = resolve(import.meta.dirname, "../.marion-build/settings-tabs");
const MODES: readonly Mode[] = process.argv.includes("--simple-only")
  ? ["simple"]
  : process.argv.includes("--advanced-only")
    ? ["advanced"]
    : ["advanced", "simple"];
const SETTINGS_TITLE = en["app.settingsPage.title"];
const SHORTCUT = process.platform === "darwin" ? "Meta+Comma" : "Control+Comma";

const instances = readDevInstanceRecords().filter(
  (record) => record.service === "app" && resolve(record.projectRoot) === resolve(process.cwd()),
);
assert.equal(instances.length, 1, "Start one dev app for this worktree first with `bun run dev`.");
const instance = instances[0];
assert.ok(instance);
assertMutationAllowed({
  command: "settings-tab-switch-e2e",
  allowMutations: process.argv.includes("--allow-mutations"),
  instanceNamed: true,
  target: instance.instanceId,
});
const logger = createMarionLogger("settings-tab-switch-e2e");
const session = await connectToDevApp(instance.remoteDebuggingPort, logger, {
  expectedRendererPort: instance.rendererPort,
  ownerPid: instance.pid,
});
const page = session.page;
page.setDefaultTimeout(15_000);

function settingsHeading(target: Page) {
  return target.getByRole("heading", { level: 1, name: SETTINGS_TITLE, exact: true });
}

function settingsShown(target: Page) {
  return target.locator(".settings-page .settings-page-title").first();
}

async function currentMode(target: Page): Promise<Mode> {
  return (await target.evaluate(() => document.querySelector(".app-window-simple") !== null)) ? "simple" : "advanced";
}

async function closeSettingsByButton(target: Page): Promise<void> {
  if (!(await settingsShown(target).isVisible())) return;
  const done = target.locator(".simple-settings-done-btn");
  if (await done.isVisible()) await done.click();
  else await target.locator(".settings-page-close").click();
  await settingsShown(target).waitFor({ state: "hidden" });
}

async function closeWhatsNew(target: Page): Promise<void> {
  await target.locator(".app-loading").waitFor({ state: "hidden" });
  const whatsNew = target.getByRole("dialog", { name: en["update.whatsNew.title"] });
  if (!(await whatsNew.isVisible())) return;
  await whatsNew.getByRole("button", { name: en["update.whatsNew.done"] }).click();
  await whatsNew.waitFor({ state: "detached" });
}

async function switchMode(target: Page, mode: Mode): Promise<void> {
  await closeWhatsNew(target);
  if ((await currentMode(target)) === mode) return;
  await closeSettingsByButton(target);
  const name = en[mode === "simple" ? "app.rail.switchToSimple" : "app.rail.switchToAdvanced"];
  await target.getByRole("button", { name, exact: true }).first().click();
  await target.waitForFunction(
    (simple) => (document.querySelector(".app-window-simple") !== null) === simple,
    mode === "simple",
  );
}

async function openSettings(target: Page): Promise<void> {
  if (!(await settingsHeading(target).isVisible())) await target.keyboard.press(SHORTCUT);
  await settingsHeading(target).waitFor();
  await target.locator('.settings-modal-nav[role="tablist"] > [role="tab"]').first().waitFor();
}

async function settle(target: Page): Promise<void> {
  await target.evaluate(
    () =>
      new Promise<void>((done) => {
        requestAnimationFrame(() => requestAnimationFrame(() => done()));
      }),
  );
}

async function runAgentUpdate(target: Page): Promise<void> {
  await target.evaluate(async () => {
    const agents = await window.marion.agent.listAgents();
    const agent = agents.findLast((candidate) => candidate.executive !== true);
    if (!agent) return;
    const changed = () =>
      new Promise<void>((done) => {
        const stop = window.marion.agent.onEvent((event) => {
          if (event.type !== "hidden-agents-changed") return;
          stop();
          done();
        });
      });
    const hidden = changed();
    await window.marion.agent.setAgentHidden({ agentId: agent.id, hidden: true });
    await hidden;
    const shown = changed();
    await window.marion.agent.setAgentHidden({ agentId: agent.id, hidden: false });
    await shown;
  });
}

async function measureMode(target: Page, mode: Mode, reducedMotion: boolean): Promise<ModeReport> {
  const report: ModeReport = {
    mode,
    reducedMotion,
    firstSwitch: null,
    switches: [],
    repress: [],
    arrows: null,
    update: null,
    serverSwitches: [],
    simpleDialog: null,
    problems: [],
  };
  await target.emulateMedia({ reducedMotion: reducedMotion ? "reduce" : "no-preference" });
  await switchMode(target, mode);
  await closeSettingsByButton(target);
  await openSettings(target);
  const opened = await settingsTabKeys(target);
  assert.ok(opened.selected, "Settings opened with no selected tab.");
  const keys = opened.keys;
  const firstTarget = keys.find((key) => key !== opened.selected && key !== "general") ?? keys[1] ?? "";
  report.firstSwitch = await pressSettingsTab(target, opened.selected, firstTarget, reducedMotion);
  let current = firstTarget;
  const order = [...keys.filter((key) => key !== current), ...[...keys].reverse()];
  for (const key of order) {
    if (key === current) continue;
    report.switches.push(await pressSettingsTab(target, current, key, reducedMotion));
    current = key;
  }
  report.repress = (await pressActiveSettingsTab(target, current)).problems;
  const start = keys[0] ?? current;
  if (start !== current) report.switches.push(await pressSettingsTab(target, current, start, reducedMotion));
  report.arrows = await arrowThroughSettingsTabs(target, start, Math.min(6, keys.length - 1));
  await settle(target);
  report.update = await navSurvivesUpdate(target, () => runAgentUpdate(target));
  if (!reducedMotion) {
    const serverLink = target.getByRole("button", { name: en["settings.tab.agentsAndData.title"], exact: true });
    if (await serverLink.isVisible()) {
      await serverLink.click();
      await target.getByRole("tablist", { name: en["server.settings.sections"] }).waitFor();
      await settle(target);
      const server = await settingsTabKeys(target);
      let shown = server.selected ?? server.keys[0] ?? "";
      for (const key of [...server.keys.slice(1), server.keys[0] ?? ""]) {
        if (!key || key === shown) continue;
        report.serverSwitches.push(await pressSettingsTab(target, shown, key, reducedMotion));
        if (shown === "vault" && (await target.locator('.settings-modal-tab-panel[data-tab="vault"]').count()) > 0)
          report.problems.push("The Vault page stays loaded after another section opens.");
        shown = key;
      }
    }
  }
  if (mode === "simple") report.simpleDialog = await checkSimpleDialog(target);
  await closeSettingsByButton(target);
  for (const verdict of [report.firstSwitch, ...report.switches, ...report.serverSwitches]) {
    if (verdict && verdict.problems.length > 0)
      report.problems.push(`${verdict.from} -> ${verdict.to}: ${verdict.problems.join(" ")}`);
  }
  report.problems.push(...report.repress);
  if (report.arrows && report.arrows.mountedOnTheWay.length > 0)
    report.problems.push(`Arrow keys mounted pages on the way: ${report.arrows.mountedOnTheWay.join(", ")}.`);
  if (report.arrows && report.arrows.activated !== report.arrows.landedOn)
    report.problems.push(`Enter did not open the focused tab ${report.arrows.landedOn}.`);
  if (report.update && !report.update.sameNodes) report.problems.push("An agent update rebuilt the tab list.");
  if (report.update && !report.update.focusKept) report.problems.push("An agent update lost the tab focus.");
  report.problems.push(...(report.simpleDialog?.problems ?? []));
  return report;
}

interface SimpleDialogReport {
  role: string | null;
  modal: string | null;
  name: string | null;
  sidebarInert: boolean;
  trapped: boolean;
  menu: { aboveDialog: boolean; unclipped: boolean };
  keptAfterMenuEscape: boolean;
  keptAfterDialogEscape: boolean;
  escapeClosed: boolean;
  focusReturned: boolean;
  escapes: { round: string; closed: boolean; focusReturned: boolean }[];
  problems: string[];
}

async function pressEscape(target: Page): Promise<() => Promise<string>> {
  const before = await target.evaluate(() => {
    const describe = (element: Element | null) =>
      element
        ? `${element.tagName.toLowerCase()}.${[...element.classList].slice(0, 2).join(".")}[${element.getAttribute("role") ?? ""}]`
        : "none";
    const host = window;
    host.__escapeTrace = [];
    const trace = host.__escapeTrace;
    const note = (phase: string) => (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      const element = event.target instanceof Element ? event.target : null;
      const layer = element?.closest("[role=dialog], [role=alertdialog], [role=menu], [role=listbox]") ?? null;
      trace.push(`${phase}: target ${describe(element)}, layer ${describe(layer)}, handled ${event.defaultPrevented}`);
    };
    window.addEventListener("keydown", note("first"), { capture: true, once: true });
    window.addEventListener("keydown", note("last"), { once: true });
    const layers = [...document.querySelectorAll("[role=dialog], [role=alertdialog]")].map(describe);
    return `focus ${describe(document.activeElement)}, layers ${layers.join(" ")}`;
  });
  await target.keyboard.press("Escape");
  return async () => [before, ...(await target.evaluate(() => window.__escapeTrace ?? []))].join(" | ");
}

async function checkSimpleDialog(target: Page): Promise<SimpleDialogReport> {
  const problems: string[] = [];
  await closeSettingsByButton(target);
  const settingsButton = target.locator(".simple-sidebar .simple-account-btn");
  const opener = (await settingsButton.count()) > 0 ? settingsButton.first() : null;
  if (opener) await opener.click();
  else await target.keyboard.press(SHORTCUT);
  await settingsHeading(target).waitFor();
  await settle(target);
  const dialog = await simpleSettingsDialog(target);
  if (dialog.role !== "dialog") problems.push(`The Simple Settings dialog has role ${dialog.role}.`);
  if (dialog.modal !== "true") problems.push("The Simple Settings dialog is not aria-modal.");
  if (!dialog.name) problems.push("The Simple Settings dialog has no name.");
  if (!dialog.sidebarInert) problems.push("The Simple sidebar behind Settings is not inert.");
  const trapped = await focusStaysInSimpleSettings(target, 40);
  if (!trapped) problems.push("Tab moved the focus out of Simple Settings.");
  await target.locator('.settings-modal-nav[role="tablist"] > [role="tab"][data-key="appearance"]').click();
  const themeButton = target.getByRole("button", { name: new RegExp(`^${en["settings.appearance.theme.title"]} `) });
  await themeButton.click();
  await target.getByRole("listbox").waitFor();
  const menu = await openMenuGeometry(target);
  if (!menu.aboveDialog) problems.push("An open select menu is not above the Settings dialog.");
  if (!menu.unclipped) problems.push("An open select menu is clipped.");
  await target.keyboard.press("Escape");
  await target.getByRole("listbox").waitFor({ state: "hidden" });
  await settle(target);
  const keptAfterMenuEscape = await settingsShown(target).isVisible();
  if (!keptAfterMenuEscape) problems.push("Escape on an open menu also closed Settings.");
  await target.locator('.settings-modal-nav[role="tablist"] > [role="tab"][data-key="profile"]').click();
  await target.getByRole("button", { name: en["settings.profile.edit.action"], exact: true }).click();
  const nested = target.locator('[role="dialog"]:not(.simple-settings-modal)');
  await nested.first().waitFor();
  await target.keyboard.press("Escape");
  await nested.first().waitFor({ state: "hidden" });
  await settle(target);
  const keptAfterDialogEscape = await settingsShown(target).isVisible();
  if (!keptAfterDialogEscape) problems.push("Escape on a nested dialog also closed Settings.");
  let escapeClosed = true;
  let focusReturned = true;
  const rounds = ["opened", "after-tab-press", "after-arrow-key"] as const;
  const escapes: { round: string; closed: boolean; focusReturned: boolean }[] = [];
  for (const round of rounds) {
    if (!(await settingsShown(target).isVisible())) {
      if (opener) await opener.click();
      else await target.keyboard.press(SHORTCUT);
      await settingsHeading(target).waitFor();
    }
    await settle(target);
    if (round !== "opened")
      await target.locator('.settings-modal-nav[role="tablist"] > [role="tab"][data-key="notifications"]').click();
    if (round === "after-arrow-key") await target.keyboard.press("ArrowDown");
    await settle(target);
    const explain = await pressEscape(target);
    const closed = await settingsShown(target)
      .waitFor({ state: "hidden", timeout: 2_000 })
      .then(() => true)
      .catch(() => false);
    if (!closed) {
      escapeClosed = false;
      problems.push(`Escape (${round}) did not close Simple Settings: ${await explain()}`);
      escapes.push({ round, closed, focusReturned: false });
      await closeSettingsByButton(target);
      continue;
    }
    await target
      .waitForFunction(() => document.activeElement !== document.body, undefined, { timeout: 2_000 })
      .catch(() => undefined);
    const returned = await target.evaluate(() => {
      const active = document.activeElement;
      return active instanceof HTMLElement && active.matches(".simple-sidebar .simple-account-btn");
    });
    if (!returned) focusReturned = false;
    escapes.push({ round, closed, focusReturned: returned });
  }
  if (!escapeClosed) problems.push("Escape did not close Simple Settings each time.");
  if (!focusReturned) problems.push("Focus did not return to the Settings button after closing.");
  return {
    ...dialog,
    trapped,
    menu,
    keptAfterMenuEscape,
    keptAfterDialogEscape,
    escapeClosed,
    focusReturned,
    escapes,
    problems,
  };
}

mkdirSync(OUT, { recursive: true });
await page.locator(".app-window").first().waitFor({ timeout: 60_000 });
const startMode = await currentMode(page);
const reports: ModeReport[] = [];
let failure: string | null = null;
try {
  for (const mode of MODES) {
    reports.push(await measureMode(page, mode, false));
    if (!process.argv.includes("--skip-reduced-motion")) reports.push(await measureMode(page, mode, true));
  }
} catch (error) {
  failure = error instanceof Error ? (error.stack ?? error.message) : String(error);
  await page.screenshot({ path: resolve(OUT, `failure-${LABEL}.png`) }).catch(() => undefined);
} finally {
  await page.emulateMedia({ reducedMotion: null });
  await switchMode(page, startMode).catch(() => undefined);
}
const problems = reports.flatMap((report) =>
  report.problems.map((problem) => `${report.mode}${report.reducedMotion ? " reduced" : ""}: ${problem}`),
);
const summary = {
  label: LABEL,
  passed: failure === null && problems.length === 0,
  failure,
  problems,
  totals: Object.fromEntries(
    (
      [
        "flashFrames",
        "doubleFrames",
        "noneFrames",
        "dimFrames",
        "emptyFrames",
        "holdFrames",
        "viewTransitionFrames",
        "lateContentFrames",
        "gliderJumps",
      ] as const
    ).map((field) => [
      field,
      reports
        .flatMap((report) => [report.firstSwitch, ...report.switches, ...report.serverSwitches])
        .reduce((sum, verdict) => sum + (verdict?.[field] ?? 0), 0),
    ]),
  ),
  firstSwitchGlides: reports.map((report) => ({
    mode: report.mode,
    reducedMotion: report.reducedMotion,
    gliderFrames: report.firstSwitch?.gliderFrames ?? 0,
  })),
  reports,
};
const reportPath = resolve(OUT, `report-${LABEL}.json`);
writeFileSync(reportPath, `${JSON.stringify(summary, null, 2)}\n`);
await session.close();
logger.info(`Wrote ${reportPath}. ${problems.length} problems.`);
if (!summary.passed) {
  for (const problem of problems.slice(0, 60)) logger.error(problem);
  if (failure) logger.error(failure);
  process.exitCode = 1;
}
