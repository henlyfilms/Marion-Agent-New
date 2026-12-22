import { INPUT_LIMITS } from "@marion/contracts/input-limits";
import type { ChannelSummary } from "@marion/contracts/ipc";
import {
  ArrowDown,
  ArrowUp,
  Badge,
  buttonVariants,
  ChevronRight,
  ContextMenu,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  Input,
  Pencil,
  Trash2,
} from "@marion/ui";
import type { AgentProfile } from "@marion/ui/data";
import type { createSidebarPendingStore } from "@marion/ui/features/sidebar/stores/pending-store";
import { useText } from "@marion/ui/text";
import type { JSX } from "@solidjs/web";
import { For, onCleanup, Show } from "solid-js";
import {
  type SimpleSidebarFolderTree,
  simpleFolderAgentsDeep,
  simpleFolderChannelsDeep,
  simpleFolderChatCount,
  simpleFolderDestinations,
  simpleFolderLabel,
  simpleFolderSiblingIndex,
} from "./simple-sidebar-order";

type SidebarPendingStore = ReturnType<typeof createSidebarPendingStore>;

export interface SimpleFolderController {
  tree: () => SimpleSidebarFolderTree<AgentProfile, ChannelSummary>;
  railCollapsed: () => boolean;
  folderCollapsed: (sectionId: string) => boolean;
  toggle: (sectionId: string) => void;
  unreadCount: (agents: readonly AgentProfile[], channels: readonly ChannelSummary[]) => number;
  canHoldFolder: (sectionId: string) => boolean;
  editor: SidebarPendingStore;
  startCreate: (agentId?: string, parentId?: string) => void;
  move: (sectionId: string, direction: "up" | "down") => void;
  nest: (sectionId: string, parentId: string | null) => void;
  renderAgent: (agent: AgentProfile) => JSX.Element;
  renderChannel: (channel: ChannelSummary) => JSX.Element;
}

function SimpleFolderEditor(props: { editor: SidebarPendingStore }) {
  const { t } = useText();
  const editor = () => props.editor.pending.sectionEditor;
  let element: HTMLInputElement | undefined;
  onCleanup(() => props.editor.releaseSectionNameInput(element));
  return (
    <div class="simple-folder-editor">
      <Input
        ref={(input: HTMLInputElement) => {
          element = input;
          props.editor.setSectionNameInput(input);
        }}
        class="simple-folder-editor-input"
        value={editor()?.name ?? ""}
        onValueChange={props.editor.updateSectionEditorName}
        maxlength={INPUT_LIMITS.sidebarSectionName}
        aria-label={
          editor()?.target.kind === "rename" ? t("sidebar.section.renameLabel") : t("sidebar.section.newNameLabel")
        }
        aria-invalid={editor()?.error ? "true" : undefined}
        title={editor()?.error ?? undefined}
        disabled={editor()?.saving === true}
        onKeyDown={(event) => {
          if (event.isComposing || event.keyCode === 229) return;
          if (event.key === "Enter") {
            event.preventDefault();
            void props.editor.saveSectionEditor();
          } else if (event.key === "Escape") {
            event.preventDefault();
            props.editor.cancelSectionEditor();
          }
        }}
        onBlur={(event) => {
          const input = event.currentTarget;
          if (input.ownerDocument.activeElement !== input && !editor()?.error) props.editor.cancelSectionEditor();
        }}
      />
      <Show when={editor()?.error}>
        {(message) => (
          <span class="sr-only" role="alert">
            {message()}
          </span>
        )}
      </Show>
    </div>
  );
}

export function SimpleFolderDraft(props: { controller: SimpleFolderController; parentId: string | null }) {
  const here = () => {
    const target = props.controller.editor.pending.sectionEditor?.target;
    return target?.kind === "create" && (target.parentId ?? null) === props.parentId;
  };
  return (
    <Show when={here()}>
      <SimpleFolderEditor editor={props.controller.editor} />
    </Show>
  );
}

export function SimpleFolderSection(props: { controller: SimpleFolderController; sectionId: string }) {
  const { t } = useText();
  const controller = props.controller;
  const node = () => controller.tree().nodes.get(props.sectionId);
  const custom = () => node()?.custom === true;
  const name = () => (custom() ? (node()?.name ?? "") : t("sidebar.section.unassigned"));
  const headed = () => controller.tree().headed;
  const collapsed = () => headed() && controller.folderCollapsed(props.sectionId);
  const bodyCollapsed = () => collapsed() && !controller.railCollapsed();
  const hiddenCount = () => (collapsed() ? simpleFolderChatCount(controller.tree(), props.sectionId) : 0);
  const unread = () =>
    collapsed()
      ? controller.unreadCount(
          simpleFolderAgentsDeep(controller.tree(), props.sectionId),
          simpleFolderChannelsDeep(controller.tree(), props.sectionId),
        )
      : 0;
  const sibling = () => simpleFolderSiblingIndex(controller.tree(), props.sectionId);
  const parentId = () => node()?.parentId ?? null;
  const destinations = () => simpleFolderDestinations(controller.tree(), props.sectionId);
  const label = (sectionId: string) => simpleFolderLabel(controller.tree(), sectionId);
  const editing = () => {
    const target = controller.editor.pending.sectionEditor?.target;
    return target?.kind === "rename" && target.sectionId === props.sectionId;
  };
  const bodyId = () => `simple-folder-body-${props.sectionId}`;
  const createInside = () => {
    if (controller.folderCollapsed(props.sectionId)) controller.toggle(props.sectionId);
    controller.startCreate(undefined, props.sectionId);
  };
  const onHeaderKeyDown = (event: KeyboardEvent) => {
    if (event.altKey && !event.metaKey && !event.ctrlKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
      event.preventDefault();
      controller.move(props.sectionId, event.key === "ArrowUp" ? "up" : "down");
      return;
    }
    if (event.altKey || event.metaKey || event.ctrlKey) return;
    if (event.key === "F2" && custom()) {
      event.preventDefault();
      controller.editor.startRenameSection(props.sectionId);
    } else if (event.key === "ArrowLeft" && !collapsed()) {
      event.preventDefault();
      controller.toggle(props.sectionId);
    } else if (event.key === "ArrowRight" && collapsed()) {
      event.preventDefault();
      controller.toggle(props.sectionId);
    }
  };

  return (
    <Show when={node()}>
      <section
        class={["simple-folder", { "is-custom": custom() }]}
        aria-label={custom() ? label(props.sectionId) : name()}
        data-section-id={props.sectionId}
      >
        <Show when={headed()}>
          <div class="simple-folder-head-slot" inert={controller.railCollapsed()}>
            <div class="simple-folder-head simple-collapse-fade">
              <Show when={!editing()} fallback={<SimpleFolderEditor editor={controller.editor} />}>
                <ContextMenu.Root modal={false}>
                  <ContextMenu.Trigger
                    as="button"
                    type="button"
                    class={[buttonVariants({ variant: "ghost" }), "simple-folder-header"]}
                    aria-expanded={collapsed() ? "false" : "true"}
                    aria-controls={bodyId()}
                    onClick={() => controller.toggle(props.sectionId)}
                    onKeyDown={onHeaderKeyDown}
                  >
                    <ChevronRight class="simple-folder-chevron" aria-hidden="true" />
                    <span class="simple-folder-name" title={custom() ? label(props.sectionId) : name()}>
                      {name()}
                    </span>
                    <Show when={hiddenCount() > 0}>
                      <span class="simple-folder-count" aria-hidden="true">
                        {t("sidebar.section.count", { count: hiddenCount() })}
                      </span>
                      <span class="sr-only">{t("sidebar.section.chatCount", { count: hiddenCount() })}</span>
                    </Show>
                    <Show when={unread() > 0}>
                      <Badge class="simple-folder-unread" variant="primary-light" aria-hidden="true">
                        {Math.min(unread(), 99)}
                      </Badge>
                      <span class="sr-only">{t("sidebar.folder.unread", { count: unread() })}</span>
                    </Show>
                  </ContextMenu.Trigger>
                  <ContextMenu.Portal>
                    <ContextMenu.Content class="agent-context-menu" aria-label={t("sidebar.section.actions")}>
                      <Show when={custom()}>
                        <ContextMenu.Item
                          onSelectAfterClose={() => controller.editor.startRenameSection(props.sectionId)}
                        >
                          <Pencil class="agent-context-icon size-4" aria-hidden="true" />
                          <span>{t("common.rename")}</span>
                        </ContextMenu.Item>
                        <ContextMenu.Item
                          disabled={!controller.canHoldFolder(props.sectionId)}
                          onSelectAfterClose={createInside}
                        >
                          <FolderPlus class="agent-context-icon size-4" aria-hidden="true" />
                          <span>{t("sidebar.folder.newInside")}</span>
                        </ContextMenu.Item>
                      </Show>
                      <Show when={custom() && (parentId() !== null || destinations().length > 0)}>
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
                              <Show when={parentId() !== null}>
                                <ContextMenu.Item onSelect={() => controller.nest(props.sectionId, null)}>
                                  <FolderOpen class="agent-context-icon size-4" aria-hidden="true" />
                                  <span>{t("sidebar.folder.topLevel")}</span>
                                </ContextMenu.Item>
                              </Show>
                              <For each={destinations()}>
                                {(sectionId) => (
                                  <ContextMenu.Item onSelect={() => controller.nest(props.sectionId, sectionId)}>
                                    <Folder class="agent-context-icon size-4" aria-hidden="true" />
                                    <span>{label(sectionId)}</span>
                                  </ContextMenu.Item>
                                )}
                              </For>
                            </ContextMenu.SubContent>
                          </ContextMenu.Portal>
                        </ContextMenu.Sub>
                      </Show>
                      <ContextMenu.Item
                        disabled={sibling().index <= 0}
                        onSelect={() => controller.move(props.sectionId, "up")}
                      >
                        <ArrowUp class="agent-context-icon size-4" aria-hidden="true" />
                        <span>{t("sidebar.section.moveUp")}</span>
                      </ContextMenu.Item>
                      <ContextMenu.Item
                        disabled={sibling().index < 0 || sibling().index >= sibling().total - 1}
                        onSelect={() => controller.move(props.sectionId, "down")}
                      >
                        <ArrowDown class="agent-context-icon size-4" aria-hidden="true" />
                        <span>{t("sidebar.section.moveDown")}</span>
                      </ContextMenu.Item>
                      <Show when={custom()}>
                        <ContextMenu.Separator />
                        <ContextMenu.Item
                          class="ui-action-menu-danger agent-context-danger"
                          onSelect={() => controller.editor.openDelete("section", props.sectionId)}
                        >
                          <Trash2 class="agent-context-icon agent-context-danger-icon size-4" aria-hidden="true" />
                          <span>{t("common.delete")}</span>
                        </ContextMenu.Item>
                      </Show>
                    </ContextMenu.Content>
                  </ContextMenu.Portal>
                </ContextMenu.Root>
              </Show>
            </div>
          </div>
        </Show>
        <div
          class="simple-folder-collapse"
          data-collapsed={bodyCollapsed() ? "" : undefined}
          aria-hidden={bodyCollapsed() ? "true" : undefined}
          inert={bodyCollapsed()}
        >
          <div id={bodyId()} class="simple-folder-body">
            <For each={node()?.agents ?? []}>{(agent) => controller.renderAgent(agent)}</For>
            <For each={node()?.channels ?? []}>{(channel) => controller.renderChannel(channel)}</For>
            <For each={node()?.childIds ?? []}>
              {(childId) => <SimpleFolderSection controller={controller} sectionId={childId} />}
            </For>
            <Show when={custom()}>
              <SimpleFolderDraft controller={controller} parentId={props.sectionId} />
            </Show>
          </div>
        </div>
      </section>
    </Show>
  );
}
