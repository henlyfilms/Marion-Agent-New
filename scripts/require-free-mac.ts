export function requireFreeMac(test: string): void {
  if (process.platform !== "darwin" || process.env.MARION_DEV_WINDOW_FOCUS === "foreground") return;
  throw new Error(
    `${test} starts a packaged app, which shows its windows and takes focus. Run it only after the owner says that the Mac is free, with MARION_DEV_WINDOW_FOCUS=foreground.`,
  );
}
