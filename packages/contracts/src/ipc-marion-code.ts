export const MARION_CODE_STATES = ["stopped", "starting", "ready", "error"] as const;

type MarionCodeState = (typeof MARION_CODE_STATES)[number];

export interface MarionCodeStatus {
  state: MarionCodeState;
  url: string | null;
  error: string | null;
}

export interface MarionCodePickFolderInput {
  initialPath?: string | undefined;
}
