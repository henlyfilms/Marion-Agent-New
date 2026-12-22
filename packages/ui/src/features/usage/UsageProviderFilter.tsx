import { buttonVariants, ChevronsUpDown, DropdownMenu, Filter, MotionTooltip } from "@marion/ui";
import { For, Show } from "solid-js";
import { useText } from "../../text";
import { MenuMark } from "../sidebar/SidebarFilterMenu";
import { UsageProviderMark } from "./UsageProviderMark";
import { usageProviderName } from "./usage-format";

export function UsageProviderFilter(props: {
  providers: readonly string[];
  hidden: ReadonlySet<string>;
  onChange: (hidden: string[]) => void;
}) {
  const { t } = useText();
  const shown = () => props.providers.filter((provider) => !props.hidden.has(provider));
  const label = () => {
    const count = shown().length;
    if (count === props.providers.length) return t("usage.providers.all");
    if (count === 0) return t("usage.providers.none");
    const first = shown()[0];
    return count === 1 && first !== undefined ? usageProviderName(first) : t("usage.providers.count", { count });
  };
  const toggle = (provider: string) => {
    const next = new Set(props.hidden);
    if (next.has(provider)) next.delete(provider);
    else next.add(provider);
    props.onChange([...next].filter((entry) => props.providers.includes(entry)));
  };
  return (
    <DropdownMenu.Root placement="bottom-start" gutter={4}>
      <MotionTooltip content={label()} placement="bottom">
        <DropdownMenu.Trigger
          aria-label={`${t("usage.providers.label")} ${label()}`}
          data-filtered={shown().length !== props.providers.length ? "" : undefined}
          class={buttonVariants({ variant: "ghost", size: "sm", class: "usage-crumb-button" })}
          disabled={props.providers.length === 0}
        >
          <Filter aria-hidden="true" class="usage-compact-icon" />
          <span class="usage-provider-label" aria-hidden="true">
            {label()}
          </span>
          <ChevronsUpDown aria-hidden="true" />
        </DropdownMenu.Trigger>
      </MotionTooltip>
      <DropdownMenu.Portal>
        <DropdownMenu.Content class="ui-action-menu usage-crumb-menu" aria-label={t("usage.providers.label")}>
          <DropdownMenu.CheckboxItem
            checked={props.hidden.size === 0}
            closeOnSelect={false}
            onChange={() => props.onChange(props.hidden.size === 0 ? [...props.providers] : [])}
          >
            <MenuMark on={props.hidden.size === 0} mixed={props.hidden.size > 0 && shown().length > 0} />
            <span>{t("usage.providers.all")}</span>
          </DropdownMenu.CheckboxItem>
          <Show when={props.providers.length > 0}>
            <DropdownMenu.Separator />
          </Show>
          <For each={props.providers}>
            {(provider) => (
              <DropdownMenu.CheckboxItem
                checked={!props.hidden.has(provider)}
                closeOnSelect={false}
                onChange={() => toggle(provider)}
              >
                <MenuMark on={!props.hidden.has(provider)} />
                <span class="usage-provider-icon-slot" aria-hidden="true">
                  <UsageProviderMark provider={provider} />
                </span>
                <span>{usageProviderName(provider)}</span>
              </DropdownMenu.CheckboxItem>
            )}
          </For>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
