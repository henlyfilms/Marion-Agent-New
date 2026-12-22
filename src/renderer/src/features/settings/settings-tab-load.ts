import { useText } from "@marion/ui/text";
import { type Accessor, createSignal, untrack } from "solid-js";
import { whileSettingsTabActive } from "./settings-tab-activity";

export interface SettingsTabLoad {
  error: Accessor<string | null>;
  retry: () => void;
}

export function loadWhileSettingsTabActive<Loaded>(options: {
  read: () => Promise<Loaded>;
  show: (loaded: Loaded) => void;
  follow?: (changed: () => void) => () => void;
  failed: () => string;
}): SettingsTabLoad {
  const { errorMessage } = useText();
  const [error, setError] = createSignal<string | null>(null);
  let request = 0;

  function load(): void {
    const current = ++request;
    options.read().then(
      (loaded) => {
        if (current !== request) return;
        setError(null);
        options.show(loaded);
      },
      (failure: unknown) => {
        if (current === request) setError(errorMessage(failure, options.failed()));
      },
    );
  }

  whileSettingsTabActive(() => {
    load();
    const stop = options.follow?.(() => {
      if (untrack(error)) load();
    });
    return () => {
      request += 1;
      stop?.();
    };
  });

  return { error, retry: load };
}
