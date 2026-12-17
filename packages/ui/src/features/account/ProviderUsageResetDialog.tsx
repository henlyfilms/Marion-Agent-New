import type { ProviderUsageResetOutcome } from "@marion/contracts/ipc";
import { ConfirmDialog, Gauge } from "@marion/ui";
import { useText } from "../../text";

export function providerUsageResetNotice(
  outcome: ProviderUsageResetOutcome,
  name: string,
  t: ReturnType<typeof useText>["t"],
): string {
  const text: Record<ProviderUsageResetOutcome, string> = {
    reset: t("provider.account.resetUsageDone", { name }),
    nothingToReset: t("provider.account.resetUsageNothing", { name }),
    noCredit: t("provider.account.resetUsageNoCredit", { name }),
    alreadyRedeemed: t("provider.account.resetUsageAlreadyRedeemed", { name }),
  };
  return text[outcome];
}

export function ProviderUsageResetDialog(props: {
  name: string | null;
  creditsLeft: number;
  onCancel: () => void;
  onConfirm: () => Promise<void> | undefined;
}) {
  const { t } = useText();
  return (
    <ConfirmDialog
      open={props.name !== null}
      tone="default"
      icon={<Gauge aria-hidden="true" />}
      title={t("provider.account.resetUsageTitle", { name: props.name ?? "" })}
      description={t("provider.account.resetUsageDescription", { count: props.creditsLeft })}
      confirmLabel={t("provider.account.resetUsage")}
      pendingLabel={t("provider.account.resetUsagePending")}
      initialFocus="cancel"
      onCancel={props.onCancel}
      onConfirm={props.onConfirm}
    />
  );
}
