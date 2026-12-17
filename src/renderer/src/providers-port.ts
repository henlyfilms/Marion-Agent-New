import type { MarionDesktopApi } from "@marion/contracts/ipc";

export interface ProvidersPort {
  cancelProviderCodeLogin: MarionDesktopApi["cancelProviderCodeLogin"];
  connectProvider: MarionDesktopApi["connectProvider"];
  connectProviderInMainlandChina: MarionDesktopApi["connectProviderInMainlandChina"];
  cancelProviderSignIn: MarionDesktopApi["cancelProviderSignIn"];
  refreshAgentProviders: MarionDesktopApi["refreshAgentProviders"];
  setProviderOn: MarionDesktopApi["setProviderOn"];
  setProviderHidden: MarionDesktopApi["setProviderHidden"];
  restartProvider: MarionDesktopApi["restartProvider"];
  cancelProviderRestart: MarionDesktopApi["cancelProviderRestart"];
  chooseInstalledCli: MarionDesktopApi["chooseInstalledCli"];
  startProviderCodeLogin: MarionDesktopApi["startProviderCodeLogin"];
  providerRuntimes: MarionDesktopApi["providerRuntimes"];
  connectProviderAccount: MarionDesktopApi["connectProviderAccount"];
  connectProviderAccountKey: MarionDesktopApi["connectProviderAccountKey"];
  cancelProviderAccountSignIn: MarionDesktopApi["cancelProviderAccountSignIn"];
  renameProviderAccount: MarionDesktopApi["renameProviderAccount"];
  removeProviderAccount: MarionDesktopApi["removeProviderAccount"];
  setProviderAccountPool: MarionDesktopApi["setProviderAccountPool"];
  setLiveVoiceAccount: MarionDesktopApi["setLiveVoiceAccount"];
  signOutProvider: MarionDesktopApi["signOutProvider"];
  providerUsageResets: MarionDesktopApi["providerUsageResets"];
  resetProviderUsage: MarionDesktopApi["resetProviderUsage"];
  providerAdmin: MarionDesktopApi["providerAdmin"];
}

export function providersPort(): ProvidersPort {
  return window.marion;
}
