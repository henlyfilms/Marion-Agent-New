import { bugReportPlatform, type FeedbackFacts, type FeedbackHost } from "@openbot/contracts/feedback";
import { app } from "electron";
import { version as developmentVersion } from "../../package.json";

export function feedbackFacts(host?: FeedbackHost): FeedbackFacts {
  const platform = bugReportPlatform(process.platform);
  return {
    platform,
    version: app.isPackaged ? app.getVersion() : developmentVersion,
    os: `${platform} ${process.getSystemVersion()} (${process.arch})`,
    builtFromSource: !app.isPackaged,
    ...(host ? { host } : {}),
  };
}
