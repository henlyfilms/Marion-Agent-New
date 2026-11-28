import type { OpenBotDesktopApi } from "@openbot/contracts/ipc";

export type LinuxComputerPort = OpenBotDesktopApi["linuxComputer"];

export function linuxComputerPort(): LinuxComputerPort {
  return window.openbot.linuxComputer;
}
