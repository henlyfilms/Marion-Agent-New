import { DropdownMenu, Gift, MotionTooltip } from "@marion/ui";
import { createSignal, For, Show } from "solid-js";
import { useText } from "../../text";

export interface HelpMenuNews {
  headline: string;
  date: string;
}

export interface HelpMenuProps {
  news: readonly HelpMenuNews[];
  triggerClass?: string;
  placement?: "right-end" | "bottom-start" | "bottom-end";
  tooltipPlacement?: "right" | "bottom";
  onOpen?: () => void;
  onOpenWhatsNew: () => void;
}

export function HintBulbIcon() {
  return (
    <svg class="help-hint-bulb" viewBox="0 0 16 16" aria-hidden="true">
      <path
        class="help-hint-bulb-glow"
        d="M8 1.75a4.5 4.5 0 0 0-2.62 8.16c.4.29.62.72.62 1.2v.39h4v-.39c0-.48.22-.91.62-1.2A4.5 4.5 0 0 0 8 1.75Z"
      />
      <path
        class="help-hint-bulb-glass"
        d="M8 1.75a4.5 4.5 0 0 0-2.62 8.16c.4.29.62.72.62 1.2v.39h4v-.39c0-.48.22-.91.62-1.2A4.5 4.5 0 0 0 8 1.75Z"
      />
      <path class="help-hint-bulb-filament" d="M6.75 7.6 8 8.75 9.25 7.6M8 8.75v2.6" />
      <path class="help-hint-bulb-base" d="M6.25 13.1h3.5M6.9 14.6h2.2" />
    </svg>
  );
}

function releaseDate(value: string): Date {
  const [year = 0, month = 1, day = 1] = value.split("-").map(Number);
  return new Date(year, month - 1, day);
}

export function HelpMenu(props: HelpMenuProps) {
  const { t, format } = useText();
  const [open, setOpen] = createSignal(false);
  return (
    <DropdownMenu.Root
      placement={props.placement ?? "right-end"}
      gutter={props.placement?.startsWith("bottom") ? 4 : 10}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) props.onOpen?.();
      }}
    >
      <MotionTooltip content={t("app.help.label")} placement={props.tooltipPlacement} suppressed={open()}>
        <DropdownMenu.Trigger class={props.triggerClass} aria-label={t("app.help.label")}>
          <HintBulbIcon />
        </DropdownMenu.Trigger>
      </MotionTooltip>
      <DropdownMenu.Portal>
        <DropdownMenu.Content class="agent-context-menu help-menu" aria-label={t("app.help.label")}>
          <Show when={props.news.length > 0}>
            <div class="ui-menu-label" aria-hidden="true">
              {t("app.help.whatsNew")}
            </div>
            <For each={props.news}>
              {(item) => (
                <DropdownMenu.Item class="help-menu-news" onSelect={() => props.onOpenWhatsNew()}>
                  <span class="help-menu-news-headline" title={item.headline}>
                    {item.headline}
                  </span>
                  <span class="ui-menu-trailing">
                    {format.date(releaseDate(item.date), { month: "short", day: "numeric" })}
                  </span>
                </DropdownMenu.Item>
              )}
            </For>
          </Show>
          <DropdownMenu.Item onSelect={() => props.onOpenWhatsNew()}>
            <Gift class="agent-context-icon size-4" aria-hidden="true" />
            <span>{t("app.help.changelog")}</span>
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
