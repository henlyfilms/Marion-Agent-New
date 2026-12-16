import { PHONE_BUILD_HEADER, PHONE_BUILD_META, PHONE_REFRESH_DATA_EVENT } from "@marion/contracts/ipc";
import type { PhoneResync } from "./transport";

const QUIET_MS = 2_000;
const CHECK_MS = 1_000;
const EDITABLE_SELECTOR = "input, textarea, select";

type RefreshStep = "refresh-data" | "reload";

export interface AppRefreshOptions {
  onResync: (listener: (resync: PhoneResync) => void) => () => void;
  busy: () => boolean;
  saveDrafts: () => void;
  reload: () => void;
  report: (text: string, error: unknown) => void;
  fetchBuild: () => Promise<string | null>;
  now: () => number;
}

function pageBuild(): string | null {
  return document.querySelector<HTMLMetaElement>(`meta[name="${PHONE_BUILD_META}"]`)?.content ?? null;
}

export async function servedBuild(): Promise<string | null> {
  const response = await fetch("/", { method: "HEAD", cache: "no-store", credentials: "same-origin" });
  if (!response.ok) throw new Error(`The Mac answered with status ${response.status}.`);
  return response.headers.get(PHONE_BUILD_HEADER);
}

function editableFocused(): boolean {
  const active = document.activeElement;
  return active instanceof HTMLElement && (active.isContentEditable || active.matches(EDITABLE_SELECTOR));
}

export function installAppRefresh(options: AppRefreshOptions): () => void {
  let step: RefreshStep | null = null;
  let timer = 0;
  let composing = false;
  let lastActivity = options.now();

  const activity = () => {
    lastActivity = options.now();
  };
  const compositionStart = () => {
    composing = true;
    activity();
  };
  const compositionEnd = () => {
    composing = false;
    activity();
  };

  const quiet = () => {
    if (options.busy() || composing) return false;
    if (document.visibilityState === "hidden") return true;
    return !editableFocused() && options.now() - lastActivity >= QUIET_MS;
  };

  const run = () => {
    window.clearTimeout(timer);
    timer = 0;
    const next = step;
    if (next === null) return;
    if (!quiet()) {
      timer = window.setTimeout(run, CHECK_MS);
      return;
    }
    step = null;
    options.saveDrafts();
    if (next === "reload") options.reload();
    else window.dispatchEvent(new Event(PHONE_REFRESH_DATA_EVENT));
  };

  const schedule = (next: RefreshStep) => {
    if (step !== "reload") step = next;
    run();
  };

  const resynced = () => {
    const build = pageBuild();
    void options
      .fetchBuild()
      .then(
        (served) => (build !== null && served !== null && served !== build ? "reload" : "refresh-data"),
        (error: unknown) => {
          options.report("The app version on the Mac could not be read", error);
          return "refresh-data" as const;
        },
      )
      .then(schedule);
  };

  const wake = () => {
    if (step !== null) run();
  };

  document.addEventListener("input", activity, true);
  document.addEventListener("keydown", activity, true);
  document.addEventListener("pointerdown", activity, true);
  document.addEventListener("compositionstart", compositionStart, true);
  document.addEventListener("compositionend", compositionEnd, true);
  document.addEventListener("focusout", wake, true);
  document.addEventListener("visibilitychange", wake);
  const stopResync = options.onResync(resynced);
  return () => {
    stopResync();
    window.clearTimeout(timer);
    document.removeEventListener("input", activity, true);
    document.removeEventListener("keydown", activity, true);
    document.removeEventListener("pointerdown", activity, true);
    document.removeEventListener("compositionstart", compositionStart, true);
    document.removeEventListener("compositionend", compositionEnd, true);
    document.removeEventListener("focusout", wake, true);
    document.removeEventListener("visibilitychange", wake);
  };
}
