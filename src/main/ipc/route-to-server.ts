import { LOCAL_SERVER_ID } from "@openbot/contracts/ipc";

export function routeToServer<T>(serverId: string, local: () => T | Promise<T>): Promise<T> {
  if (serverId !== LOCAL_SERVER_ID) return Promise.reject(new Error(`Unknown server: ${serverId}`));
  return Promise.resolve(local());
}
