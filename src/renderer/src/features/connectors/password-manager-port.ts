import type { OpenBotDesktopApi } from "@openbot/contracts/ipc";

type DesktopPasswordManagers = OpenBotDesktopApi["passwordManagers"];

export type PasswordManagerPort = Pick<
  DesktopPasswordManagers,
  "list" | "connect" | "cancel" | "disconnect" | "openSignIn" | "onChanged"
>;

export function passwordManagerPort(): PasswordManagerPort {
  const api = () => window.openbot.passwordManagers;
  return {
    list: () => api().list(),
    connect: (input) => api().connect(input),
    cancel: (manager) => api().cancel(manager),
    disconnect: (manager) => api().disconnect(manager),
    openSignIn: (manager) => api().openSignIn(manager),
    onChanged: (listener) => api().onChanged(listener),
  };
}
