export function runsAsServer(
  environment: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): boolean {
  return platform === "linux" && environment.MARION_SERVER === "1";
}
