import type { ChannelSummary } from "@marion/contracts/ipc";
import {
  Check,
  ChevronRight,
  ContextMenu,
  Folder,
  FolderInput,
  FolderPlus,
  Hash,
  LabelTooltip,
  LabelTooltipTrigger,
  Pencil,
  Pin,
  PinOff,
  Trash2,
} from "@marion/ui";
import { useText } from "@marion/ui/text";
import type { JSX } from "@solidjs/web";
import { For, omit, Show } from "solid-js";

interface SimpleMoveToMenuProps {
  folders: readonly { id: string; label: string }[];
  folderId: string | null;
  onMove: (folderId: string | null) => void;
  onNewFolder: () => void;
}

interface SimpleChannelMenuProps extends SimpleMoveToMenuProps {
  pinned: boolean;
  deletable: boolean;
  onNewChannel: () => void;
  onTogglePin: () => void;
  onEdit: () => void;
  onDelete: () => void;
}

function FolderChoiceIcon(props: { chosen: boolean }) {
  return (
    <Show when={props.chosen} fallback={<Folder class="agent-context-icon size-4" aria-hidden="true" />}>
      <Check class="agent-context-icon size-4" aria-hidden="true" />
    </Show>
  );
}

export function SimpleMoveToMenu(props: SimpleMoveToMenuProps) {
  const { t } = useText();
  return (
    <ContextMenu.Sub>
      <ContextMenu.SubTrigger>
        <FolderInput class="agent-context-icon size-4" aria-hidden="true" />
        <span>{t("sidebar.moveTo")}</span>
        <ChevronRight class="agent-context-submenu-chevron size-4" aria-hidden="true" />
      </ContextMenu.SubTrigger>
      <ContextMenu.Portal>
        <ContextMenu.SubContent
          class="ui-action-menu agent-context-menu agent-context-submenu"
          aria-label={t("sidebar.moveTo")}
        >
          <For each={props.folders}>
            {(folder) => (
              <ContextMenu.Item onSelect={() => props.onMove(folder.id)}>
                <FolderChoiceIcon chosen={props.folderId === folder.id} />
                <span>{folder.label}</span>
              </ContextMenu.Item>
            )}
          </For>
          <ContextMenu.Item onSelect={() => props.onMove(null)}>
            <FolderChoiceIcon chosen={props.folderId === null} />
            <span>{t("sidebar.section.unassigned")}</span>
          </ContextMenu.Item>
          <ContextMenu.Separator />
          <ContextMenu.Item onSelectAfterClose={() => props.onNewFolder()}>
            <FolderPlus class="agent-context-icon size-4" aria-hidden="true" />
            <span>{t("sidebar.new.section")}</span>
          </ContextMenu.Item>
        </ContextMenu.SubContent>
      </ContextMenu.Portal>
    </ContextMenu.Sub>
  );
}

function SimpleChannelMenu(props: SimpleChannelMenuProps) {
  const { t } = useText();
  return (
    <ContextMenu.Portal>
      <ContextMenu.Content class="agent-context-menu" aria-label={t("sidebar.channelMenu.label")}>
        <ContextMenu.Item onSelectAfterClose={() => props.onNewChannel()}>
          <Hash class="agent-context-icon size-4" aria-hidden="true" />
          <span>{t("sidebar.new.channel")}</span>
        </ContextMenu.Item>
        <ContextMenu.Item data-cuelume-tap="toggle" onSelect={() => props.onTogglePin()}>
          <Show when={props.pinned} fallback={<Pin class="agent-context-icon size-4" aria-hidden="true" />}>
            <PinOff class="agent-context-icon size-4" aria-hidden="true" />
          </Show>
          <span>{props.pinned ? t("sidebar.unpin") : t("sidebar.pin")}</span>
        </ContextMenu.Item>
        <SimpleMoveToMenu
          folders={props.folders}
          folderId={props.folderId}
          onMove={props.onMove}
          onNewFolder={props.onNewFolder}
        />
        <ContextMenu.Item onSelectAfterClose={() => props.onEdit()}>
          <Pencil class="agent-context-icon size-4" aria-hidden="true" />
          <span>{t("sidebar.channelMenu.edit")}</span>
        </ContextMenu.Item>
        <ContextMenu.Separator />
        <ContextMenu.Item
          class="ui-action-menu-danger agent-context-danger"
          disabled={!props.deletable}
          onSelect={() => props.onDelete()}
        >
          <Trash2 class="agent-context-icon agent-context-danger-icon size-4" aria-hidden="true" />
          <span>{t("sidebar.channelMenu.delete")}</span>
        </ContextMenu.Item>
      </ContextMenu.Content>
    </ContextMenu.Portal>
  );
}

export function SimpleChannelItem(
  props: SimpleChannelMenuProps & {
    channel: Pick<ChannelSummary, "id" | "name">;
    class: string;
    collapsed: boolean;
    children: JSX.Element;
  },
) {
  const menu = omit(props, "channel", "class", "collapsed", "children");
  return (
    <LabelTooltip content={props.channel.name} placement="right" disabled={!props.collapsed}>
      <LabelTooltipTrigger
        as="div"
        class={props.class}
        data-reorder-id={`channel:${props.channel.id}`}
        data-reorder-static=""
        data-channel-id={props.channel.id}
      >
        <ContextMenu.Root modal={false}>
          {props.children}
          <SimpleChannelMenu {...menu} />
        </ContextMenu.Root>
      </LabelTooltipTrigger>
    </LabelTooltip>
  );
}
