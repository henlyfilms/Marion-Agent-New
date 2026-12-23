import { expect, it, vi } from "vitest";
import { appSettingRowOpener } from "./setting-link-targets";

it("opens the Billing page in the main window, and gives a chat window no button", () => {
  const openRow = vi.fn();
  const openBilling = vi.fn();
  const opener = (chatWindow: boolean) =>
    appSettingRowOpener(() => ({ platform: "darwin", chatWindow }), openRow, openBilling)("usage.billing");
  opener(false)?.();
  expect(openBilling).toHaveBeenCalledOnce();
  expect(openRow).not.toHaveBeenCalled();
  expect(opener(true)).toBeUndefined();
});
