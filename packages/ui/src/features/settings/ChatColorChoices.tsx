import type { AvatarColor } from "@marion/contracts/ipc";
import type { AppTextKey } from "@marion/i18n";
import type { JSX } from "@solidjs/web";
import { ColorPickerTrigger } from "../../color-picker";
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "../../item";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../select";
import { useText } from "../../text";
import {
  AGENT_BUBBLE_SOURCE_LABEL,
  AGENT_BUBBLE_SOURCES,
  type AgentBubbleSource,
  CHAT_COLOR_SOURCE_LABEL,
  CHAT_COLOR_SOURCES,
  type ChatColorPreference,
  type ChatColorSource,
} from "../conversation/own-bubble";
import { useChatColorName } from "./ChatColorPicker";
import { ChatColorDot, createChatColorPopup } from "./ChatColorSetting";

function SourceSelect<Value extends string>(props: {
  label: string;
  options: readonly Value[];
  labelOf: (value: Value) => string;
  value: Value;
  onChange: (value: Value) => void;
  mount?: HTMLElement | undefined;
}): JSX.Element {
  return (
    <Select<Value>
      class="settings-modal-select"
      options={[...props.options]}
      value={props.value}
      onChange={(value) => value && props.onChange(value)}
      placement="bottom-end"
      itemComponent={(itemProps) => (
        <SelectItem item={itemProps.item}>{props.labelOf(itemProps.item.rawValue)}</SelectItem>
      )}
    >
      <SelectTrigger size="sm" aria-label={props.label}>
        <SelectValue<Value>>{(state) => props.labelOf(state.selectedOption())}</SelectValue>
      </SelectTrigger>
      <SelectContent mount={props.mount} />
    </Select>
  );
}

function TextColorTrigger(props: {
  label: string;
  value: AvatarColor | null;
  onChange: (value: AvatarColor | null) => void;
}): JSX.Element {
  const { t } = useText();
  const name = useChatColorName();
  const popup = createChatColorPopup(
    () => props.value,
    (value) => props.onChange(value),
  );
  return (
    <div class="settings-modal-select">
      <ColorPickerTrigger label={props.label} expanded={popup.open()} onClick={popup.toggle}>
        <ChatColorDot ref={popup.dot} color={popup.shown()} open={popup.open()} />
        <span class="ui-select-value">
          {popup.shown() === null ? t("settings.chatColors.automatic") : name(popup.shown())}
        </span>
      </ColorPickerTrigger>
      {popup.popup(props.label)}
    </div>
  );
}

function ChoiceRow(props: { titleKey: AppTextKey; descriptionKey: AppTextKey; children: JSX.Element }): JSX.Element {
  const { t } = useText();
  return (
    <Item data-settings-row={props.titleKey} class="settings-modal-row">
      <ItemContent>
        <ItemTitle>{t(props.titleKey)}</ItemTitle>
        <ItemDescription>{t(props.descriptionKey)}</ItemDescription>
      </ItemContent>
      <ItemActions>{props.children}</ItemActions>
    </Item>
  );
}

export interface ChatColorChoicesProps {
  value: ChatColorPreference;
  onChange: (change: Partial<ChatColorPreference>) => void;
  mount?: HTMLElement | undefined;
}

export function ChatColorChoices(props: ChatColorChoicesProps): JSX.Element {
  const { t } = useText();
  return (
    <>
      <ChoiceRow
        titleKey="settings.chatColors.ownBubble.title"
        descriptionKey="settings.chatColors.ownBubble.description"
      >
        <SourceSelect<ChatColorSource>
          label={t("settings.chatColors.ownBubble.title")}
          options={CHAT_COLOR_SOURCES}
          labelOf={(value) => t(CHAT_COLOR_SOURCE_LABEL[value])}
          value={props.value.ownBubble}
          onChange={(ownBubble) => props.onChange({ ownBubble })}
          mount={props.mount}
        />
      </ChoiceRow>
      <ChoiceRow titleKey="settings.chatColors.ownText.title" descriptionKey="settings.chatColors.ownText.description">
        <TextColorTrigger
          label={t("settings.chatColors.ownText.title")}
          value={props.value.ownText}
          onChange={(ownText) => props.onChange({ ownText })}
        />
      </ChoiceRow>
      <ChoiceRow
        titleKey="settings.chatColors.agentBubble.title"
        descriptionKey="settings.chatColors.agentBubble.description"
      >
        <SourceSelect<AgentBubbleSource>
          label={t("settings.chatColors.agentBubble.title")}
          options={AGENT_BUBBLE_SOURCES}
          labelOf={(value) => t(AGENT_BUBBLE_SOURCE_LABEL[value])}
          value={props.value.agentBubble}
          onChange={(agentBubble) => props.onChange({ agentBubble })}
          mount={props.mount}
        />
      </ChoiceRow>
      <ChoiceRow
        titleKey="settings.chatColors.agentText.title"
        descriptionKey="settings.chatColors.agentText.description"
      >
        <TextColorTrigger
          label={t("settings.chatColors.agentText.title")}
          value={props.value.agentText}
          onChange={(agentText) => props.onChange({ agentText })}
        />
      </ChoiceRow>
    </>
  );
}
