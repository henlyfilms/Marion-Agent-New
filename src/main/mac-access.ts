import { MAC_AUTOMATION_TARGETS, type MacAccessResult, type MacAutomationResult } from "@marion/contracts/ipc";
import { createMarionLogger, toLogValue } from "@marion/logging";
import { Effect } from "effect";
import { desktopCapturer, systemPreferences } from "electron";
import { requestMacAutomation } from "./mac-automation";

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
  if (systemPreferences.getMediaAccessStatus("screen") === "granted") return "granted" satisfies AccessStatus;
  yield* Effect.tryPromise(() =>
    desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: 1, height: 1 } }),
  ).pipe(
    Effect.catch((error) =>
      Effect.sync(() => logger.warn("Screen Recording access could not be requested.", { cause: toLogValue(error) })),
    ),
  );
  return systemPreferences.getMediaAccessStatus("screen") === "granted"
    ? ("granted" satisfies AccessStatus)
    : ("denied" satisfies AccessStatus);
});

function automationAccess(results: readonly MacAutomationResult[]): MacAccessResult[] {
  return results.map((result) => ({ item: result.target, status: result.status }));
}

export const requestMacAccess = Effect.fn("requestMacAccess")(function* (platform: NodeJS.Platform) {
  if (platform !== "darwin") {
    const automation = yield* requestMacAutomation(platform, MAC_AUTOMATION_TARGETS);
    return [
      { item: "microphone", status: "failed" },
      { item: "accessibility", status: "failed" },
      { item: "screen-recording", status: "failed" },
      ...automationAccess(automation),
    ] satisfies MacAccessResult[];
  }
  const microphone = yield* requestMicrophone();
  const accessibility = yield* requestAccessibility();
  const screen = yield* requestScreen();
  const automation = yield* requestMacAutomation(platform, MAC_AUTOMATION_TARGETS);
  return [
    { item: "microphone", status: microphone },
    { item: "accessibility", status: accessibility },
    { item: "screen-recording", status: screen },
    ...automationAccess(automation),
  ] satisfies MacAccessResult[];
});
