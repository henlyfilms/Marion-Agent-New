import type { FullAccessPreference } from "@marion/contracts/ipc";
import { createStore, onSettled } from "solid-js";
import { settingsPort } from "./settings-port";

interface FullAccessControl {
  enabled: () => boolean;
  ready: () => boolean;
  set: (enabled: boolean) => Promise<void>;
}

export function useFullAccess(): FullAccessControl {
  const [state, setState] = createStore({ enabled: false, loaded: false, saving: false });

  function apply(preference: FullAccessPreference): void {
    setState((current) => {
      current.enabled = preference.enabled;
      current.loaded = true;
    });
  }

  onSettled(() => {
    void settingsPort()
      .getFullAccessPreference()
      .then(apply)
      .catch(() => undefined);
    return settingsPort().onFullAccessPreference(apply);
  });

  async function set(enabled: boolean): Promise<void> {
    setState((current) => {
      current.saving = true;
    });
    try {
      apply(await settingsPort().setFullAccessPreference({ enabled }));
    } finally {
      setState((current) => {
        current.saving = false;
      });
    }
  }

  return { enabled: () => state.enabled, ready: () => state.loaded && !state.saving, set };
}
