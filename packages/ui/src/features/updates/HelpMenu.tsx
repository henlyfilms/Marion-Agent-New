import { CircleQuestionMark, DropdownMenu, Gift, MotionTooltip } from "@marion/ui";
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
          <CircleQuestionMark aria-hidden="true" />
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
