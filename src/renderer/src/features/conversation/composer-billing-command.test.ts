import { sourceText } from "@marion/i18n/source";
import { commandForSubmit } from "@marion/ui/features/conversation/composer-commands";
import { expect, it, vi } from "vitest";
import { composerCommands } from "./composer-command-list";

function commands(openBilling?: (account: string | null) => void) {
  return composerCommands({
    text: { t: sourceText, errorMessage: () => "" },
    compactionRunning: false,
    working: false,
    ownerCommands: false,
    efforts: [],
    effort: undefined,
    effortLabel: (effort) => effort,
    openBilling,
  });
}

it.each([
  ["/billing", null],
  ["/billing claude", "claude"],
  ["/billing chat", "chatgpt"],
  ["/billing gemini", "google"],
  ["/billing nothing", null],
])("%s opens Billing for %s", (text, account) => {
  const open = vi.fn();
  const typed = commandForSubmit(commands(open), text);
  void typed?.command.run(typed.argument);
  expect(open).toHaveBeenCalledExactlyOnceWith(account);
});

it("is not offered where Billing cannot open", () => {
  expect(commands().map((command) => command.name)).not.toContain("billing");
});
