import type {
  ExternalDestination,
  LocalSigningFailure,
  LocalSigningStatus,
  LocalSigningStep,
  MacHealthCapability,
  MacHealthTarget,
  MacPermissionHealth,
} from "@marion/contracts/ipc";
import {
  LocalSigningRow,
  MacPermissionsHealthRows,
  macHealthTargetKey,
} from "@marion/ui/features/settings/MacPermissionsHealth";
import { createStore, onCleanup } from "solid-js";
import { appPort } from "../../app-port";
import { whileSettingsTabActive } from "./settings-tab-activity";

const SETTINGS_PANE = {
  "full-disk-access": "mac-full-disk-access",
  "files-and-folders": "mac-files-and-folders",
  "removable-volumes": "mac-files-and-folders",
  accessibility: "mac-accessibility",
  "screen-recording": "mac-screen-recording",
  automation: "mac-automation",
} as const satisfies Record<MacHealthCapability, ExternalDestination>;

interface HealthState {
  health: MacPermissionHealth | null;
  checking: boolean;
  failed: boolean;
  asking: string | null;
}

export function MacPermissionsHealthPanel() {
  const [state, setState] = createStore<HealthState>({ health: null, checking: false, failed: false, asking: null });
  let disposed = false;
  let latestRequest = 0;
  let checkRunning = false;
  let askRunning = false;

  async function settle(read: () => Promise<MacPermissionHealth>): Promise<void> {
    latestRequest += 1;
    const request = latestRequest;
    try {
      const health = await read();
      if (!disposed && request === latestRequest)
        setState((draft) => {
          draft.health = health;
          draft.failed = false;
        });
    } catch {
      if (!disposed && request === latestRequest)
        setState((draft) => {
          draft.failed = true;
        });
    }
  }

  async function check(): Promise<void> {
    if (checkRunning || askRunning) return;
    checkRunning = true;
    setState((draft) => {
      draft.checking = true;
    });
    await settle(() => appPort().macAutomation.health());
    checkRunning = false;
    if (!disposed)
      setState((draft) => {
        draft.checking = false;
      });
  }

  async function ask(target: MacHealthTarget): Promise<void> {
    if (askRunning) return;
    askRunning = true;
    setState((draft) => {
      draft.asking = macHealthTargetKey(target);
    });
    await settle(() => appPort().macAutomation.askHealth(target));
    askRunning = false;
    if (!disposed)
      setState((draft) => {
        draft.asking = null;
      });
  }

  onCleanup(() => {
    disposed = true;
  });
  whileSettingsTabActive(() => {
    const recheck = () => void check();
    window.addEventListener("focus", recheck);
    void check();
    return () => window.removeEventListener("focus", recheck);
  });

  return (
    <MacPermissionsHealthRows
      health={state.health}
      checking={state.checking}
      failed={state.failed}
      asking={state.asking}
      onCheck={() => void check()}
      onAsk={(target) => void ask(target)}
      onOpenSettings={(capability) => void appPort().openExternal(SETTINGS_PANE[capability])}
    />
  );
}

interface SigningState {
  status: LocalSigningStatus | null;
  loadFailed: boolean;
  busy: boolean;
  step: LocalSigningStep | null;
  failure: LocalSigningFailure | null;
  done: boolean;
}

export function LocalSigningCard() {
  const [state, setState] = createStore<SigningState>({
    status: null,
    loadFailed: false,
    busy: false,
    step: null,
    failure: null,
    done: false,
  });
  let disposed = false;
  let setupRunning = false;

  async function load(): Promise<void> {
    try {
      const status = await appPort().macAutomation.signingStatus();
      if (!disposed)
        setState((draft) => {
          draft.status = status;
          draft.loadFailed = false;
        });
    } catch {
      if (!disposed)
        setState((draft) => {
          draft.loadFailed = true;
        });
    }
  }

  async function setUp(): Promise<void> {
    if (setupRunning) return;
    setupRunning = true;
    setState((draft) => {
      draft.busy = true;
      draft.step = "starting";
      draft.failure = null;
      draft.done = false;
    });
    try {
      const result = await appPort().macAutomation.setUpSigning();
      if (!disposed)
        setState((draft) => {
          draft.status = result.status;
          draft.failure = result.failure;
          draft.done = result.failure === null;
        });
    } catch {
      if (!disposed)
        setState((draft) => {
          draft.failure = "failed";
        });
    } finally {
      setupRunning = false;
      if (!disposed)
        setState((draft) => {
          draft.busy = false;
          draft.step = null;
        });
    }
  }

  onCleanup(() => {
    disposed = true;
  });
  whileSettingsTabActive(() => {
    const stop = appPort().macAutomation.onSigningProgress((step) => {
      if (setupRunning)
        setState((draft) => {
          draft.step = step;
        });
    });
    void load();
    return stop;
  });

  return (
    <LocalSigningRow
      status={state.status}
      step={state.step}
      busy={state.busy}
      failure={state.failure}
      done={state.done}
      loadFailed={state.loadFailed}
      onSetUp={() => void setUp()}
    />
  );
}
