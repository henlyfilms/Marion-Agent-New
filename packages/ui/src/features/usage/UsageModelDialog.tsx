import { Button, Dialog, IconButton, X } from "@marion/ui";
import { Show } from "solid-js";
import { useText } from "../../text";
import { UsageProviderMark } from "./UsageProviderMark";
import { usageCost, usageNumber, usageProviderName } from "./usage-format";
import type { UsagePanelModel } from "./usage-panel-model";

export function UsageModelDialog(props: {
  model: UsagePanelModel | null;
  name: (model: UsagePanelModel) => string;
  onClose: () => void;
  onSetPrice: ((model: string) => void) | null;
}) {
  const text = useText();
  const { t, format } = text;
  return (
    <Dialog.Root
      open={props.model !== null}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay class="ui-confirm-dialog-overlay">
          <Dialog.Content as="section" class="ui-dialog-content usage-model-dialog">
            <Show when={props.model}>
              {(model) => {
                const priced = () => model().processedTokens - model().unpricedTokens;
                const cacheBase = () =>
                  model().tokens.uncachedInput + model().tokens.cachedInput + model().tokens.cacheCreation;
                return (
                  <>
                    <header class="usage-model-header">
                      <UsageProviderMark provider={model().provider} />
                      <div>
                        <Dialog.Title as="h2">{props.name(model())}</Dialog.Title>
                        <p>{usageProviderName(model().provider)}</p>
                      </div>
                      <IconButton label={t("common.close")} variant="ghost" onClick={() => props.onClose()}>
                        <X />
                      </IconButton>
                    </header>
                    <dl class="usage-model-figures">
                      <div>
                        <dt>{t("usage.model.cost")}</dt>
                        <dd>{usageCost(model().costUsd, text)}</dd>
                      </div>
                      <div>
                        <dt>{t("usage.model.tokens")}</dt>
                        <dd>{usageNumber(model().processedTokens, text)}</dd>
                      </div>
                      <div>
                        <dt>{t("usage.model.perMillion")}</dt>
                        <dd>
                          {priced() > 0
                            ? usageCost((model().costUsd / priced()) * 1_000_000, text)
                            : t("usage.noValue")}
                        </dd>
                      </div>
                      <div>
                        <dt>{t("usage.model.cacheHit")}</dt>
                        <dd>
                          {cacheBase() > 0
                            ? format.percent(model().tokens.cachedInput / cacheBase(), { maximumFractionDigits: 1 })
                            : t("usage.noValue")}
                        </dd>
                      </div>
                    </dl>
                    <p class="usage-model-line">
                      {t("usage.model.shareOfCost", {
                        share: format.percent(model().costShare, { maximumFractionDigits: 1 }),
                      })}
                      {" · "}
                      {t("usage.model.billing", {
                        api: usageCost(model().billing.api.costUsd, text),
                        subscription: usageCost(model().billing.subscription.costUsd, text),
                      })}
                    </p>
                    <Show when={model().unpricedTokens > 0}>
                      <div class="usage-model-unpriced">
                        <span>
                          {t("usage.model.noPrice", {
                            count: model().unpricedTokens,
                            tokens: usageNumber(model().unpricedTokens, text),
                          })}
                        </span>
                        <Show when={props.onSetPrice}>
                          {(setPrice) => (
                            <Button variant="outline" size="sm" type="button" onClick={() => setPrice()(model().model)}>
                              {t("usage.prices.setOne")}
                            </Button>
                          )}
                        </Show>
                      </div>
                    </Show>
                  </>
                );
              }}
            </Show>
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
