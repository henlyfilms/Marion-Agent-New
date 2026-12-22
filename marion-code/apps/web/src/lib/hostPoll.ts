export interface HostPoll {
  readonly refresh: () => void;
  readonly stop: () => void;
}

export interface HostPollOptions<Value> {
  readonly load: () => Promise<Value>;
  readonly everyMs: number;
  readonly isActive: () => boolean;
  readonly subscribeActive: (listener: () => void) => () => void;
  readonly onValue: (value: Value, startedAt: number) => void;
  readonly onError: (error: unknown) => void;
}

export function startHostPoll<Value>(options: HostPollOptions<Value>): HostPoll {
  let running = false;
  let again = false;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const run = async () => {
    clearTimeout(timer);
    if (stopped || running || !options.isActive()) return;
    running = true;
    again = false;
    const startedAt = Date.now();
    try {
      const value = await options.load();
      if (!stopped) options.onValue(value, startedAt);
    } catch (error) {
      if (!stopped) options.onError(error);
    }
    running = false;
    if (stopped) return;
    timer = setTimeout(() => void run(), again ? 0 : options.everyMs);
  };

  const unsubscribe = options.subscribeActive(() => void run());
  void run();

  return {
    refresh: () => {
      again = running;
      void run();
    },
    stop: () => {
      stopped = true;
      clearTimeout(timer);
      unsubscribe();
    },
  };
}
