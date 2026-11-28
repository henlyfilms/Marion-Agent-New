export const SYNC_CAPABILITY = "sync-v1";

type SyncKeyVersion = readonly [key: string, version: string];

export type SyncClientMessage =
  | { type: "sync-subscribe"; collection: string; have: SyncKeyVersion[]; more: boolean }
  | { type: "sync-unsubscribe"; collection: string }
  | { type: "sync-barrier"; id: string }
  | { type: "sync-log-subscribe"; log: string; after: string | null; limit: number }
  | { type: "sync-log-older"; log: string; id: string; before: string; limit: number };
