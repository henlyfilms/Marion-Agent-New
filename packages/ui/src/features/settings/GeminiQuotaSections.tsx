import {
  type GeminiBatchKeyStatus,
  type GeminiReserveSetting,
  geminiReserveChoices,
  isGeminiBatchKeyInput,
} from "@marion/contracts/ipc";
import {
  Badge,
  Button,
  Input,
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  SettingsSection,
} from "@marion/ui";
import { createSignal, Show } from "solid-js";
import { useText } from "../../text";

export interface ProviderGeminiReserve {
  value: GeminiReserveSetting | null;
  pending: boolean;
  error: string | null;
  onChange: (percent: number) => void;
}

export interface ProviderGeminiBatchKey {
  value: GeminiBatchKeyStatus | null;
  pending: boolean;
  error: string | null;
  onSave: (key: string | null) => void;
}

export function GeminiQuotaSection(props: {
  reserve: ProviderGeminiReserve | undefined;
  batchKey: ProviderGeminiBatchKey | undefined;
  disabled: boolean | undefined;
  menuMount: HTMLElement | undefined;
}) {
  const { t } = useText();
  return (
    <SettingsSection title={t("provider.settings.quota")}>
      <ItemGroup class="settings-modal-card">
        <Show when={props.reserve}>
          {(reserve) => <GeminiReserveRow reserve={reserve()} disabled={props.disabled} menuMount={props.menuMount} />}
        </Show>
        <Show when={props.batchKey}>
          {(batchKey) => <GeminiBatchKeyRow batchKey={batchKey()} disabled={props.disabled} />}
        </Show>
      </ItemGroup>
    </SettingsSection>
  );
}

function GeminiReserveRow(props: {
  reserve: ProviderGeminiReserve;
  disabled: boolean | undefined;
  menuMount: HTMLElement | undefined;
}) {
  const { t } = useText();
  const label = (percent: number) =>
    percent === 0 ? t("provider.settings.geminiReserveOff") : t("provider.settings.geminiReservePercent", { percent });
  return (
    <Item class="settings-modal-row" data-settings-row="provider.settings.geminiReserve">
      <ItemContent>
        <ItemTitle id="provider-settings-gemini-reserve-label">{t("provider.settings.geminiReserve")}</ItemTitle>
        <Show
          when={props.reserve.error}
          fallback={<ItemDescription>{t("provider.settings.geminiReserveDescription")}</ItemDescription>}
        >
          {(message) => (
            <ItemDescription class="provider-settings-error" role="alert">
              {message()}
            </ItemDescription>
          )}
        </Show>
      </ItemContent>
      <Show when={props.reserve.value}>
        {(value) => (
          <ItemActions>
            <Select<number>
              options={geminiReserveChoices(value().percent)}
              value={value().percent}
              disabled={Boolean(props.disabled || props.reserve.pending)}
              placement="bottom-end"
              onChange={(percent) => {
                if (percent === null || percent === props.reserve.value?.percent) return;
                props.reserve.onChange(percent);
              }}
              itemComponent={(item) => <SelectItem item={item.item}>{label(item.item.rawValue)}</SelectItem>}
            >
              <SelectTrigger size="sm" aria-labelledby="provider-settings-gemini-reserve-label">
                <SelectValue<number>>
                  {(state) => {
                    const selected = state.selectedOption();
                    return selected === undefined ? "" : label(selected);
                  }}
                </SelectValue>
              </SelectTrigger>
              <SelectContent mount={props.menuMount} />
            </Select>
          </ItemActions>
        )}
      </Show>
    </Item>
  );
}

function GeminiBatchKeyRow(props: { batchKey: ProviderGeminiBatchKey; disabled: boolean | undefined }) {
  const { t } = useText();
  const [draft, setDraft] = createSignal("");
  const busy = () => Boolean(props.disabled || props.batchKey.pending || props.batchKey.value === null);
  const valid = () => draft().trim().length > 0 && isGeminiBatchKeyInput(draft().trim());
  const save = () => {
    if (!valid()) return;
    props.batchKey.onSave(draft().trim());
    setDraft("");
  };
  return (
    <Item class="settings-modal-row" data-settings-row="provider.settings.geminiBatchKey">
      <ItemContent>
        <ItemTitle>{t("provider.settings.geminiBatchKey")}</ItemTitle>
        <Show
          when={props.batchKey.error}
          fallback={<ItemDescription>{t("provider.settings.geminiBatchKeyDescription")}</ItemDescription>}
        >
          {(message) => (
            <ItemDescription class="provider-settings-error" role="alert">
              {message()}
            </ItemDescription>
          )}
        </Show>
        <Input
          size="sm"
          type="password"
          spellcheck={false}
          autocomplete="off"
          placeholder={t("provider.settings.geminiBatchKeyPlaceholder")}
          aria-label={t("provider.settings.geminiBatchKey")}
          disabled={busy()}
          value={draft()}
          onValueChange={setDraft}
          onKeyDown={(event: KeyboardEvent) => {
            if (event.key === "Enter") save();
          }}
        />
      </ItemContent>
      <ItemActions>
        <Badge variant="secondary">
          {props.batchKey.value?.saved
            ? t("provider.settings.geminiBatchKeySaved")
            : t("provider.settings.geminiBatchKeyNotSaved")}
        </Badge>
        <Button type="button" variant="outline" size="sm" disabled={busy() || !valid()} onClick={save}>
          {t("provider.settings.geminiBatchKeySave")}
        </Button>
        <Show when={props.batchKey.value?.saved}>
          <Button type="button" variant="ghost" size="sm" disabled={busy()} onClick={() => props.batchKey.onSave(null)}>
            {t("provider.settings.geminiBatchKeyRemove")}
          </Button>
        </Show>
      </ItemActions>
    </Item>
  );
}
