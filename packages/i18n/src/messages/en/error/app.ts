import { defineMessages } from "../../../message";

export const messages = defineMessages("error.app", {
  "error.app.externalLinkProtocol": "Only HTTP(S) links can open in the external browser.",
  "error.app.notificationsUnsupported": "This system does not support desktop notifications.",
  "error.app.notificationSettingsMissing": "This system has no notification settings page.",
  "error.app.notReady": "Marion Agent is not ready.",
  "error.app.macSecureStorageUnavailable": "macOS secure storage is unavailable.",
  "error.app.secretStorageUnavailable": "System secret storage is unavailable.",
  "error.app.windowBlockedBySecuritySoftware":
    "Security software on this computer probably stopped the Marion Agent window. In your security software, for example Kaspersky, add Marion Agent.exe as a trusted application. Then start Marion Agent again.",
});
