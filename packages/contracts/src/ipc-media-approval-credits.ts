export interface MediaApprovalCreditsSetting {
  agents: boolean;
  askWhenBlocked: boolean;
  credits: number;
  imageModel: string | null;
  videoModel: string | null;
}

export const DEFAULT_MEDIA_APPROVAL_CREDITS_SETTING: MediaApprovalCreditsSetting = {
  agents: true,
  askWhenBlocked: true,
  credits: 50,
  imageModel: null,
  videoModel: null,
};
