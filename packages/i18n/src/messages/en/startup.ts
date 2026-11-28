import { defineMessages } from "../../message";

export const messages = defineMessages("startup", {
  "startup.failedTitle": "Marion Agent couldn’t start",
  "startup.failedBody":
    "{message}\n\nYour local data was not reset or overwritten. See the troubleshooting guide for recovery steps.",
  "startup.archiveChangedTitle": "Marion Agent files were changed",
  "startup.archiveChangedBody":
    "Another program changed the Marion Agent file app.asar. Marion Agent runs now, but it will not open after you quit it.\n\nInstall it again from the latest release on GitHub (henlyfilms/Marion-Agent-New) or from your local build (bun run dist:mac). Your local data stays.",
  "startup.archiveChangedDownload": "Open releases on GitHub",
  "startup.filesDamagedBody":
    "Some Marion Agent files are damaged or missing.\n\nInstall it again from the latest release on GitHub (henlyfilms/Marion-Agent-New) or from your local build (bun run dist:mac). Your local data stays.",
  "startup.newerDataUpdatingTitle": "Updating Marion Agent",
  "startup.newerDataUpdatingBody":
    "A newer version of Marion Agent saved your data. Marion Agent installs the latest version and then opens again.\n\nYour local data was not reset or overwritten.",
  "startup.newerDataTitle": "Install the latest Marion Agent",
  "startup.newerDataBody":
    "A newer version of Marion Agent saved your data, and this version ({version}) cannot open it. Install the latest release from GitHub, or build it on this Mac with bun run dist:mac, to open your data.\n\nYour local data was not reset or overwritten.",
  "startup.newerDataDownload": "Open releases on GitHub",
  "startup.newerDataGuide": "Open guide",
  "startup.newerDataQuit": "Quit",
  "startup.newerDataLoopTitle": "The latest Marion Agent did not open",
  "startup.newerDataLoopBody":
    "A newer version of Marion Agent saved your data, and this version ({version}) cannot open it. Marion Agent {loopVersion} stopped before it opened several times in a row, so it is not installed again.\n\nInstall a version newer than {loopVersion} when one is available. To get help, open the guide.\n\nYour local data was not reset or overwritten.",
  "startup.newerDataReleases": "Show releases",
  "startup.recoveryWindowTitle": "Marion Agent recovery",
  "startup.recoveryTitle": "Marion Agent did not open",
  "startup.recoveryBody": {
    one: "Marion Agent {version} stopped before it opened, {count} time in a row. Your local data was not reset or overwritten.",
    other:
      "Marion Agent {version} stopped before it opened, {count} times in a row. Your local data was not reset or overwritten.",
  },
  "startup.recoveryHint":
    "Try again, or install the last version that opened. To get help, export the diagnostics and send the file with your report.",
  "startup.recoveryHintLatest":
    "Marion Agent found no earlier version that can open your data. Try again, or install the latest version. To get help, export the diagnostics and send the file with your report.",
  "startup.recoveryRetry": "Try again",
  "startup.recoveryPreviousVersion": "Download previous version",
  "startup.recoveryLatestVersion": "Download latest version",
  "startup.recoveryExportDiagnostics": "Export diagnostics",
  "startup.recoveryOpenDataFolder": "Open data folder",
  "startup.recoveryQuit": "Quit",
  "startup.recoveryDiagnosticsSaved": "The diagnostics file is saved.",
  "startup.recoveryActionFailed": "Marion Agent could not do this action.",
});
