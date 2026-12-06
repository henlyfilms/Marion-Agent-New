import type { UpdateStatus } from "@marion/contracts/ipc";
import { isDynamicRecord, isString } from "@marion/contracts/runtime-values";
import { Effect } from "effect";
import { PreferenceStore } from "./preference-file";

export const RELEASE_READY_NOTICE_FILE = "release-ready-notice.json";

interface ReleaseReadyNotice {
  readonly notifiedVersion: string | null;
}

export type ReleaseReadyNoticeStore = PreferenceStore<ReleaseReadyNotice>;

export function createReleaseReadyNoticeStore(path: string): ReleaseReadyNoticeStore {
  return new PreferenceStore<ReleaseReadyNotice>({
    path,
    defaultValue: { notifiedVersion: null },
    decode: (parsed) =>
      isDynamicRecord(parsed) &&
      parsed.version === 1 &&
      (parsed.notifiedVersion === null || isString(parsed.notifiedVersion))
        ? { notifiedVersion: parsed.notifiedVersion }
        : null,
  });
}

function installableReleaseVersion(status: UpdateStatus): string | null {
  if (status.phase !== "available" && status.phase !== "ready") return null;
  const version = status.availableVersion?.trim();
  if (!version || version === status.currentVersion) return null;
  return version;
}

export interface ReleaseReadyNotifierOptions {
  readonly store: ReleaseReadyNoticeStore;
  readonly show: (version: string) => boolean;
  readonly onWriteFailed?: ((error: unknown) => void) | undefined;
}

export function createReleaseReadyNotifier(
  options: ReleaseReadyNotifierOptions,
): (status: UpdateStatus) => Promise<void> {
  let claimed: string | null = options.store.get().notifiedVersion;
  return (status) => {
    const version = installableReleaseVersion(status);
    if (version === null || version === claimed) return Promise.resolve();
    if (!options.show(version)) return Promise.resolve();
    claimed = version;
    return Effect.runPromise(options.store.set({ notifiedVersion: version })).then(
      () => undefined,
      (error: unknown) => options.onWriteFailed?.(error),
    );
  };
}
