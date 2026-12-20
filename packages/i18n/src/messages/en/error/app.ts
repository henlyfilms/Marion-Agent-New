import { defineMessages } from "../../../message";

export const messages = defineMessages("error.app", {
  "error.app.profileExpected": "Expected an app profile directory.",
  "error.app.profileOtherUser": "The profile belongs to a different user.",
  "error.app.privateKeyExpected": "Expected a private key file.",
  "error.app.launcherStopped": "The process launcher has stopped.",
  "error.app.externalLinkProtocol": "Only HTTP(S) links can open in the external browser.",
  "error.app.notificationsUnsupported": "This system does not support desktop notifications.",
  "error.app.notificationSettingsMissing": "This system has no notification settings page.",
  "error.app.notReady": "Marion Agent is not ready.",
  "error.app.macSecureStorageUnavailable": "macOS secure storage is unavailable.",
  "error.app.secretStorageUnavailable": "System secret storage is unavailable.",
  "error.app.windowBlockedBySecuritySoftware":
    "Security software on this computer probably stopped the Marion Agent window. In your security software, for example Kaspersky, add Marion Agent.exe as a trusted application. Then start Marion Agent again.",
  "error.app.marionCodeMissing":
    "Marion Code is missing from this copy of Marion Agent. Install the latest Marion Agent update.",
  "error.app.marionCodeNoPort": "Marion Code could not get a local port. Restart Marion Code.",
  "error.app.marionCodeLaunchFailed": "Marion Code could not open. Restart Marion Code.",
  "error.app.marionCodeExitedDuringStart": "Marion Code stopped while it started (code {code}): {detail}",
  "error.app.marionCodeExitedDuringStartNoDetail": "Marion Code stopped while it started (code {code}).",
  "error.app.marionCodeStopped": "Marion Code stopped. Restart Marion Code to continue.",
  "error.app.marionCodeCrashed": "Marion Code stopped unexpectedly (code {code}). Restart Marion Code to continue.",
  "error.app.marionCodeGaveUp":
    "Marion Code stopped too many times, and Marion Agent does not start it again by itself. Last problem: {detail}",
  "error.app.marionCodeTimedOut": "Marion Code took too long to start. Restart Marion Code.",
});
