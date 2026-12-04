import {
  ArrowRightToLine,
  AudioLines,
  CircleDot,
  DropdownMenu,
  File,
  Image,
  Kbd,
  MessageCirclePlus,
  MessageCircleQuestionMark,
  Plus,
  Puzzle,
} from "@marion/ui";
import { useText } from "@marion/ui/text";
import { createSignal, For, Show } from "solid-js";
import type { AgentProfile } from "../../data";
import { AgentAvatar } from "../agents/AgentAvatar";
import { AgentNewChatDialog } from "./AgentNewChatDialog";

export type ComposerMoveTarget = Pick<AgentProfile, "id" | "name" | "avatarSeed" | "avatarHue" | "avatarUrl">;

export interface ComposerMoveToChatMenu {
  targets: readonly ComposerMoveTarget[];
  canMovePromptAndFiles: boolean;
  canMoveFilesOnly: boolean;
  onMovePromptAndFiles: (targetAgentId: string) => void;
  onMoveFilesOnly: (targetAgentId: string) => void;
}

export interface ComposerAddMenuProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  disabled: boolean;
  attachDisabled?: boolean | undefined;
  onAttach?: (() => void) | undefined;
  onScreenshots?: (() => void) | undefined;
  screenshotsShortcut?: string | undefined;
  onPickSkill?: (() => void) | undefined;
  onTeach?: (() => void) | undefined;
  onSideQuestion?: (() => void) | undefined;
  onVoice?: (() => void) | undefined;
  moveToChat?: ComposerMoveToChatMenu | undefined;
  newChat?:
    | {
        agent: Pick<AgentProfile, "name" | "avatarSeed" | "avatarHue" | "avatarUrl">;
        start: () => Promise<void>;
        disabled?: boolean | undefined;
      }
    | undefined;
}

export function ComposerAddMenu(props: ComposerAddMenuProps) {
  const { t } = useText();
  const [confirmingNewChat, setConfirmingNewChat] = createSignal(false);
  let skillPickerChosen = false;
  const attach = () => {
    props.onOpenChange(false);
    props.onAttach?.();
  };
  const attachFromKey = (event: KeyboardEvent) => {
    if (event.key === "Enter" || event.key === " ") attach();
  };
  return (
    <>
      <DropdownMenu.Root
        open={props.open}
        onOpenChange={(open) => {
          props.onOpenChange(open);
          const chosen = skillPickerChosen;
          skillPickerChosen = false;
          if (open || !chosen) return;
          requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => props.onPickSkill?.())));
        }}
        placement="top-start"
        gutter={8}
        modal={false}
      >
        <DropdownMenu.Trigger class="composer-button" aria-label={t("composer.add.label")} disabled={props.disabled}>
          <Plus aria-hidden="true" />
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content aria-label={t("composer.add.label")}>
            <Show when={props.onAttach}>
              <DropdownMenu.Item
                disabled={props.attachDisabled ?? false}
                onPointerDown={(event) => {
                  if (event.button === 0) attach();
                }}
                onKeyDown={attachFromKey}
              >
                <File aria-hidden="true" />
                <span>{t("composer.add.files")}</span>
              </DropdownMenu.Item>
            </Show>
            <Show when={props.onScreenshots}>
              {(open) => (
                <DropdownMenu.Item
                  disabled={props.attachDisabled ?? false}
                  onSelectAfterClose={() => {
                    requestAnimationFrame(() => open()());
                  }}
                >
                  <Image aria-hidden="true" />
                  <span>{t("composer.add.screenshots")}</span>
                  <Show when={props.screenshotsShortcut}>
                    {(shortcut) => <Kbd class="composer-add-shortcut">{shortcut()}</Kbd>}
                  </Show>
                </DropdownMenu.Item>
              )}
            </Show>
            <Show when={props.onPickSkill}>
              <DropdownMenu.Item
                onPointerDown={(event) => {
                  if (event.button === 0) skillPickerChosen = true;
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") skillPickerChosen = true;
                }}
              >
                <Puzzle aria-hidden="true" />
                <span>{t("composer.add.skill")}</span>
              </DropdownMenu.Item>
            </Show>
            <Show when={props.onTeach}>
              {(teach) => (
                <DropdownMenu.Item onSelectAfterClose={() => teach()()}>
                  <CircleDot class="composer-add-record" aria-hidden="true" />
                  <span>{t("composer.add.teach")}</span>
                </DropdownMenu.Item>
              )}
            </Show>
            <Show when={props.onSideQuestion}>
              {(open) => (
                <>
                  <DropdownMenu.Separator />
                  <DropdownMenu.Item
                    onSelectAfterClose={() => {
                      requestAnimationFrame(() => open()());
                    }}
                  >
                    <MessageCircleQuestionMark aria-hidden="true" />
                    <span>{t("conversation.sidePanel.pane.question")}</span>
                  </DropdownMenu.Item>
                </>
              )}
            </Show>
            <Show when={props.onVoice}>
              {(open) => (
                <DropdownMenu.Item
                  onSelectAfterClose={() => {
                    requestAnimationFrame(() => open()());
                  }}
                >
                  <AudioLines aria-hidden="true" />
                  <span>{t("conversation.sidePanel.pane.voice")}</span>
                </DropdownMenu.Item>
              )}
            </Show>
            <Show
              when={
                props.moveToChat &&
                props.moveToChat.targets.length > 0 &&
                (props.moveToChat.canMovePromptAndFiles || props.moveToChat.canMoveFilesOnly)
                  ? props.moveToChat
                  : undefined
              }
            >
              {(move) => (
                <>
                  <DropdownMenu.Separator />
                  <Show when={move().canMovePromptAndFiles}>
                    <DropdownMenu.Sub overlap gutter={4}>
                      <DropdownMenu.SubTrigger>
                        <ArrowRightToLine aria-hidden="true" />
                        <span>{t("composer.move.promptAndFiles")}</span>
                      </DropdownMenu.SubTrigger>
                      <DropdownMenu.Portal>
                        <DropdownMenu.SubContent class="ui-action-menu" aria-label={t("composer.move.promptAndFiles")}>
                          <For each={move().targets}>
                            {(target) => (
                              <DropdownMenu.Item onSelect={() => move().onMovePromptAndFiles(target.id)}>
                                <AgentAvatar
                                  seed={target.avatarSeed}
                                  hue={target.avatarHue}
                                  url={target.avatarUrl}
                                  class="size-4"
                                />
                                <span>{target.name}</span>
                              </DropdownMenu.Item>
                            )}
                          </For>
                        </DropdownMenu.SubContent>
                      </DropdownMenu.Portal>
                    </DropdownMenu.Sub>
                  </Show>
                  <Show when={move().canMoveFilesOnly}>
                    <DropdownMenu.Sub overlap gutter={4}>
                      <DropdownMenu.SubTrigger>
                        <File aria-hidden="true" />
                        <span>{t("composer.move.filesOnly")}</span>
                      </DropdownMenu.SubTrigger>
                      <DropdownMenu.Portal>
                        <DropdownMenu.SubContent class="ui-action-menu" aria-label={t("composer.move.filesOnly")}>
                          <For each={move().targets}>
                            {(target) => (
                              <DropdownMenu.Item onSelect={() => move().onMoveFilesOnly(target.id)}>
                                <AgentAvatar
                                  seed={target.avatarSeed}
                                  hue={target.avatarHue}
                                  url={target.avatarUrl}
                                  class="size-4"
                                />
                                <span>{target.name}</span>
                              </DropdownMenu.Item>
                            )}
                          </For>
                        </DropdownMenu.SubContent>
                      </DropdownMenu.Portal>
                    </DropdownMenu.Sub>
                  </Show>
                </>
              )}
            </Show>
            <Show when={props.newChat}>
              {(newChat) => (
                <>
                  <DropdownMenu.Separator />
                  <DropdownMenu.Item
                    disabled={newChat().disabled ?? false}
                    onSelectAfterClose={() => setConfirmingNewChat(true)}
                  >
                    <MessageCirclePlus aria-hidden="true" />
                    <span>{t("composer.newChat.action")}</span>
                  </DropdownMenu.Item>
                </>
              )}
            </Show>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      <Show when={props.newChat}>
        {(newChat) => (
          <AgentNewChatDialog
            agent={newChat().agent}
            open={confirmingNewChat()}
            onClose={() => setConfirmingNewChat(false)}
            start={() => newChat().start()}
          />
        )}
      </Show>
    </>
  );
}
