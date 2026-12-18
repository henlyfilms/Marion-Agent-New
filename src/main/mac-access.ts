import { homedir } from "node:os";
import {
  MAC_ACCESS_STATES,
  MAC_AUTOMATION_TARGETS,
  type MacAccessItem,
  type MacAccessResult,
  type MacAccessState,
  type MacAutomationTarget,
} from "@marion/contracts/ipc";
import { isOneOf } from "@marion/contracts/runtime-values";
import { createMarionLogger, toLogValue } from "@marion/logging";
import { Effect } from "effect";
import { desktopCapturer, systemPreferences } from "electron";
import { requestMacAutomation } from "./mac-automation";
import {
  askScreenRecording,
  launchHidden,
  listFolder,
  listVolumes,
  type MacHealthProbes,
  openForRead,
  quitIfHidden,
  runJxa,
} from "./mac-permission-health";

const logger = createMarionLogger("mac-access");

type AccessStatus = MacAccessResult["status"];

const requestMicrophone = Effect.fn("MacAccess.microphone")(function* () {
  if (systemPreferences.getMediaAccessStatus("microphone") === "granted") return "granted" satisfies AccessStatus;
  const allowed = yield* Effect.tryPromise(() => systemPreferences.askForMediaAccess("microphone")).pipe(
    Effect.orElseSucceed(() => null),
  );
  if (allowed === null) return "failed" satisfies AccessStatus;
  return allowed ? ("granted" satisfies AccessStatus) : ("denied" satisfies AccessStatus);
});

const requestAccessibility = Effect.fn("MacAccess.accessibility")(function* () {
  const trusted = yield* Effect.try(() => systemPreferences.isTrustedAccessibilityClient(true)).pipe(
    Effect.orElseSucceed(() => null),
  );
  if (trusted === null) return "failed" satisfies AccessStatus;
  return trusted ? ("granted" satisfies AccessStatus) : ("denied" satisfies AccessStatus);
});

const requestScreen = Effect.fn("MacAccess.screen")(function* () {
  yield* Effect.tryPromise(() =>
    desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: 1, height: 1 } }),
  ).pipe(
    Effect.catch((error) =>
      Effect.sync(() => logger.warn("Screen Recording access could not be requested.", { cause: toLogValue(error) })),
    ),
  );
});

const screenProbes = {
  screenStatus: screenAccessStatus,
  requestScreen: async () => {
    await Effect.runPromise(requestScreen());
  },
};

type MacSystemPreferences = Pick<typeof systemPreferences, "getMediaAccessStatus" | "isTrustedAccessibilityClient">;

function mediaState(status: string): MacAccessState {
  return isOneOf(MAC_ACCESS_STATES, status) ? status : "unknown";
}

export function readMacAccessState(
  platform: NodeJS.Platform,
  item: MacAccessItem,
  preferences: MacSystemPreferences = systemPreferences,
): MacAccessState {
  if (platform !== "darwin") return "unknown";
  try {
    if (item === "microphone") return mediaState(preferences.getMediaAccessStatus("microphone"));
    if (item === "screen-recording") return mediaState(preferences.getMediaAccessStatus("screen"));
    if (item === "accessibility") return preferences.isTrustedAccessibilityClient(false) ? "granted" : "unknown";
    return "unknown";
  } catch {
    return "unknown";
  }
}

const requestAutomationItem = Effect.fn("MacAccess.automation")(function* (
  platform: NodeJS.Platform,
  target: MacAutomationTarget,
) {
  const [result] = yield* requestMacAutomation(platform, [target]);
  return result?.status ?? ("failed" satisfies AccessStatus);
});

export const requestMacAccessItem = Effect.fn("requestMacAccessItem")(function* (
  platform: NodeJS.Platform,
  item: MacAccessItem,
) {
  if (isOneOf(MAC_AUTOMATION_TARGETS, item))
    return { item, status: yield* requestAutomationItem(platform, item) } satisfies MacAccessResult;
  if (platform !== "darwin") return { item, status: "failed" } satisfies MacAccessResult;
  if (item === "microphone") return { item, status: yield* requestMicrophone() } satisfies MacAccessResult;
  if (item === "accessibility") return { item, status: yield* requestAccessibility() } satisfies MacAccessResult;
  return { item, status: yield* Effect.promise(() => askScreenRecording(screenProbes)) } satisfies MacAccessResult;
});

function trustedAccessibilityClient(askIfNeeded: boolean): boolean | null {
  try {
    return systemPreferences.isTrustedAccessibilityClient(askIfNeeded);
  } catch (error) {
    logger.warn("Accessibility access could not be read.", { cause: toLogValue(error) });
    return null;
  }
}

function screenAccessStatus(): string | null {
  try {
    return systemPreferences.getMediaAccessStatus("screen");
  } catch (error) {
    logger.warn("Screen Recording access could not be read.", { cause: toLogValue(error) });
    return null;
  }
}

export function macHealthProbes(platform: NodeJS.Platform): MacHealthProbes {
  return {
    platform,
    home: homedir(),
    now: () => new Date(),
    openForRead: (path) => openForRead(path),
    listFolder: (path, deadlineMs) => listFolder(path, deadlineMs),
    listVolumes: () => listVolumes(),
    runJxa,
    accessibilityTrusted: trustedAccessibilityClient,
    ...screenProbes,
    launchHidden,
    quitIfHidden,
    sleep: (ms) => Effect.runPromise(Effect.sleep(ms)),
  };
}
