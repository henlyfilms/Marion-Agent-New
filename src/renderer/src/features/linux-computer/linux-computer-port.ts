import type { MarionDesktopApi } from "@marion/contracts/ipc";

export type LinuxComputerPort = MarionDesktopApi["linuxComputer"];

export function linuxComputerPort(): LinuxComputerPort {
  return window.marion.linuxComputer;
}
