import type { BillingOverview } from "@marion/contracts/ipc";
import { For, Show } from "solid-js";
import { useText } from "../../text";
import { BillingReadDate, BillingSection, BillingStateNote } from "./BillingNotes";
import { usageCost } from "./usage-format";

export function BillingCloud(props: { overview: BillingOverview; refreshing: boolean; onRefresh: () => void }) {
  const text = useText();
  const { t, format } = text;
  const units = (value: number) => format.number(value, { maximumFractionDigits: 1 });
  const modal = () => props.overview.modal;
  const colab = () => props.overview.colab;
  return (
    <BillingSection title={t("billing.cloud.title")}>
      <ul class="billing-rows">
        <li class="billing-row">
          <div class="billing-row-text">
            <p class="billing-row-title">
              <strong>{t("billing.service.modal")}</strong>
              <Show when={modal().usedUsd !== null}>
                <span>{t("billing.cloud.modalUsed", { used: usageCost(modal().usedUsd, text) })}</span>
              </Show>
            </p>
            <Show when={modal().coveredUsd !== null && modal().billedUsd !== null}>
              <p class="billing-row-line">
                {t("billing.cloud.modalCovered", {
                  covered: usageCost(modal().coveredUsd, text),
                  billed: usageCost(modal().billedUsd, text),
                })}
              </p>
            </Show>
            <BillingReadDate readAt={modal().readAt} today={props.overview.today} />
            <BillingStateNote
              state={modal().state}
              service={t("billing.service.modal")}
              refreshing={props.refreshing}
              onRefresh={props.onRefresh}
            />
          </div>
        </li>
        <li class="billing-row">
          <div class="billing-row-text">
            <p class="billing-row-title">
              <strong>{t("billing.service.colab")}</strong>
              <Show when={colab().balanceUnits !== null}>
                <span>{t("billing.cloud.colabUnits", { units: units(colab().monthUnits) })}</span>
              </Show>
            </p>
            <Show when={colab().balanceUnits !== null}>
              <p class="billing-row-line">
                {t("billing.cloud.colabLeft", { balance: units(colab().balanceUnits ?? 0) })}
              </p>
            </Show>
            <BillingReadDate readAt={colab().readAt} today={props.overview.today} />
            <Show when={(colab().unitsPerHour ?? 0) > 0}>
              <p class="billing-row-line">
                {t("billing.cloud.colabRunning", { rate: units(colab().unitsPerHour ?? 0) })}
              </p>
            </Show>
            <BillingStateNote
              state={colab().state}
              service={t("billing.service.colab")}
              refreshing={props.refreshing}
              onRefresh={props.onRefresh}
            />
          </div>
        </li>
      </ul>
    </BillingSection>
  );
}

export function BillingMonths(props: { overview: BillingOverview }) {
  const text = useText();
  const { t, format } = text;
  const money = (value: number | null) => (value === null ? t("usage.noValue") : usageCost(value, text));
  return (
    <BillingSection title={t("billing.months.title")}>
      <div class="agent-usage-table billing-months">
        <table>
          <thead>
            <tr>
              <th scope="col">{t("billing.months.month")}</th>
              <th scope="col">{t("billing.months.paid")}</th>
              <th scope="col">{t("billing.months.api")}</th>
              <th scope="col">{t("billing.months.modal")}</th>
              <th scope="col">{t("billing.months.colab")}</th>
            </tr>
          </thead>
          <tbody>
            <For each={props.overview.months}>
              {(month) => (
                <tr>
                  <th scope="row">
                    {format.date(new Date(`${month.month}-15T12:00:00`), { month: "short", year: "numeric" })}
                  </th>
                  <td>{money(month.paidUsd)}</td>
                  <td>{money(month.apiUsedUsd)}</td>
                  <td>{money(month.modalUsedUsd)}</td>
                  <td>
                    {month.colabUnits === null
                      ? t("usage.noValue")
                      : format.number(month.colabUnits, { maximumFractionDigits: 1 })}
                  </td>
                </tr>
              )}
            </For>
          </tbody>
        </table>
      </div>
    </BillingSection>
  );
}
