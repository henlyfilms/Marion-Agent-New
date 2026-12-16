import { errorReference } from "@marion/user-errors";
import { createStore } from "solid-js";

export interface LatestLoadState<Value> {
  value: Value | null;
  phase: "loading" | "ready" | "error";
  errorReference: string | null;
}

export interface LatestLoad<Key, Value> {
  readonly state: Readonly<LatestLoadState<Value>>;
  load(key: Key): Promise<void>;
  refresh(): Promise<void>;
  reset(): void;
}

export function createLatestLoad<Key, Value>(options: {
  run: (key: Key) => Promise<Value>;
  remembered: (key: Key) => Value | null;
  remember: (key: Key, value: Value) => void;
  keepPrevious?: ((key: Key) => boolean) | undefined;
  initial?: Key | undefined;
}): LatestLoad<Key, Value> {
  const [state, setState] = createStore<LatestLoadState<Value>>({
    value: options.initial === undefined ? null : options.remembered(options.initial),
    phase: "loading",
    errorReference: null,
  });
  let request = 0;
  let current: { key: Key } | null = null;
  let foreground: Promise<void> | null = null;

  async function read(key: Key, quiet: boolean): Promise<void> {
    const id = ++request;
    try {
      const value = await options.run(key);
      options.remember(key, value);
      if (id !== request) return;
      setState((draft) => {
        draft.value = value;
        draft.phase = "ready";
        draft.errorReference = null;
      });
    } catch (error) {
      if (id !== request || quiet) return;
      setState((draft) => {
        draft.phase = "error";
        draft.errorReference = errorReference(error);
      });
    }
  }

  return {
    get state() {
      return state;
    },
    load(key) {
      const keep = options.keepPrevious?.(key) ?? true;
      current = { key };
      setState((draft) => {
        const known = options.remembered(key);
        if (known !== null) draft.value = known;
        else if (!keep) draft.value = null;
        draft.phase = "loading";
      });
      const running = read(key, false).finally(() => {
        if (foreground === running) foreground = null;
      });
      foreground = running;
      return running;
    },
    refresh() {
      if (foreground) return foreground;
      return current ? read(current.key, state.phase === "ready") : Promise.resolve();
    },
    reset() {
      request++;
      current = null;
      foreground = null;
      setState((draft) => {
        draft.value = null;
        draft.phase = "loading";
        draft.errorReference = null;
      });
    },
  };
}
