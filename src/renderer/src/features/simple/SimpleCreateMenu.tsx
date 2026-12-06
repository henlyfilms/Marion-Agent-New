import { Bot, buttonVariants, DropdownMenu, FolderPlus, Hash, MotionTooltip, Plus } from "@marion/ui";
import { useText } from "@marion/ui/text";
import { createSignal } from "solid-js";

export function SimpleCreateMenu(props: { onNewBot: () => void; onNewChannel: () => void; onNewFolder: () => void }) {
  const { t } = useText();
  const [open, setOpen] = createSignal(false);
  return (
    <DropdownMenu.Root placement="bottom-end" gutter={4} onOpenChange={setOpen}>
      <MotionTooltip content={t("app.simple.create")} placement="bottom" suppressed={open()}>
        <DropdownMenu.Trigger
          class={[buttonVariants({ variant: "ghost", size: "icon-sm" }), "simple-sidebar-icon-btn", "no-drag"]}
          aria-label={t("app.simple.createMenu")}
        >
          <Plus aria-hidden="true" />
        </DropdownMenu.Trigger>
      </MotionTooltip>
      <DropdownMenu.Portal>
        <DropdownMenu.Content class="ui-action-menu agent-context-menu" aria-label={t("app.simple.createMenu")}>
          <DropdownMenu.Item onSelectAfterClose={props.onNewBot}>
            <Bot class="agent-context-icon size-4" aria-hidden="true" />
            <span>{t("app.simple.newBot")}</span>
          </DropdownMenu.Item>
          <DropdownMenu.Item onSelectAfterClose={props.onNewChannel}>
            <Hash class="agent-context-icon size-4" aria-hidden="true" />
            <span>{t("app.simple.newChannel")}</span>
          </DropdownMenu.Item>
          <DropdownMenu.Item onSelectAfterClose={props.onNewFolder}>
            <FolderPlus class="agent-context-icon size-4" aria-hidden="true" />
            <span>{t("app.simple.newFolder")}</span>
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
