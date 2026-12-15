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
import { createStore, onSettled } from "solid-js";
import { appPort } from "../../app-port";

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

  async function settle(read: () => Promise<MacPermissionHealth>): Promise<void> {
    try {
      const health = await read();
      if (!disposed)
        setState((draft) => {
          draft.health = health;
          draft.failed = false;
        });
    } catch {
      if (!disposed)
        setState((draft) => {
          draft.failed = true;
        });
    }
  }

  async function check(): Promise<void> {
    if (state.checking || state.asking !== null) return;
    setState((draft) => {
      draft.checking = true;
    });
    await settle(() => appPort().macAutomation.health());
    if (!disposed)
      setState((draft) => {
        draft.checking = false;
      });
  }

  async function ask(target: MacHealthTarget): Promise<void> {
    if (state.asking !== null) return;
    setState((draft) => {
      draft.asking = macHealthTargetKey(target);
    });
    await settle(() => appPort().macAutomation.askHealth(target));
    if (!disposed)
      setState((draft) => {
        draft.asking = null;
      });
  }

  onSettled(() => {
    const recheck = () => void check();
    window.addEventListener("focus", recheck);
    void check();
    return () => {
      disposed = true;
      window.removeEventListener("focus", recheck);
    };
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
    if (state.busy) return;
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
      if (!disposed)
        setState((draft) => {
          draft.busy = false;
          draft.step = null;
        });
    }
  }

  onSettled(() => {
    const stop = appPort().macAutomation.onSigningProgress((step) => {
      if (state.busy)
        setState((draft) => {
          draft.step = step;
        });
    });
    void load();
    return () => {
      disposed = true;
      stop();
    };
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
