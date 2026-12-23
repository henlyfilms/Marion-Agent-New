import type { Effect } from "effect";
import type { GmailFailure } from "./gmail-failure";

export interface GmailMail {
  accountId: string;
  account: string;
  uid: number;
  messageId: string;
  from: { address: string; name: string };
  subject: string;
  receivedAt: string;
  verified: boolean;
  text: string;
  truncated?: boolean;
}

export interface GmailSearch {
  accountId: string;
  query: string;
  limit: number;
  onMissed?: (mails: number) => void;
}

export interface GmailMailSource {
  accountIds: () => readonly string[];
  search: (input: GmailSearch) => Effect.Effect<GmailMail[], GmailFailure>;
}
