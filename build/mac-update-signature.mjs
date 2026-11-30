import { execFileSync } from "node:child_process";
import { join } from "node:path";

export default async function signForInAppUpdates(context) {
  if (context.electronPlatformName !== "darwin") return;
  const { appInfo } = context.packager;
  const app = join(context.appOutDir, `${appInfo.productFilename}.app`);
  execFileSync(
    "codesign",
    [
      "--force",
      "--sign",
      "-",
      "--preserve-metadata=entitlements,flags",
      "--requirements",
      `=designated => identifier "${appInfo.id}"`,
      app,
    ],
    { stdio: "inherit" },
  );
}
