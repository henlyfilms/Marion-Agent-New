import { agentProviderName, MODEL_DEFAULT_PROVIDERS, type ModelDefaultProvider } from "@marion/contracts/ipc";
import {
  Alert,
  AlertContent,
  AlertDescription,
  AlertIcon,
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
  SwitchField,
  TriangleAlert,
} from "@marion/ui";
import { Show } from "solid-js";
import { useI18n } from "../../i18n-context";
import { createModelDefaultsEditor, ProviderModelDefaultRows } from "./ProviderModelDefaults";

export interface SettingsModelsTabProps {
  selectMount?: HTMLElement | undefined;
}

export function SettingsModelsTab(props: SettingsModelsTabProps) {
  const i18n = useI18n();
  const editor = createModelDefaultsEditor();
  const save = editor.save;

  return (
    <Show when={editor.state.defaults}>
      {(current) => (
        <>
          <SettingsSection
            title={i18n.t("settings.models.defaults.title")}
            description={
              <span title={i18n.t("settings.models.builderNoteDetails")}>{i18n.t("settings.models.builderNote")}</span>
            }
          >
            <ItemGroup class="settings-modal-card">
              <Item data-settings-row="settings.models.defaultProvider.title" class="settings-modal-row">
                <ItemContent>
                  <ItemTitle>{i18n.t("settings.models.defaultProvider.title")}</ItemTitle>
                  <ItemDescription>{i18n.t("settings.models.defaultProvider.description")}</ItemDescription>
                </ItemContent>
                <ItemActions>
                  <Select<ModelDefaultProvider>
                    class="settings-modal-select"
                    options={[...MODEL_DEFAULT_PROVIDERS]}
                    value={current().provider}
                    onChange={(provider) => provider && void save({ provider })}
                    placement="bottom-end"
                    itemComponent={(itemProps) => (
                      <SelectItem item={itemProps.item}>{agentProviderName(itemProps.item.rawValue)}</SelectItem>
                    )}
                  >
                    <SelectTrigger size="sm" aria-label={i18n.t("settings.models.defaultProvider.title")}>
                      <SelectValue<ModelDefaultProvider>>
                        {(state) => agentProviderName(state.selectedOption())}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent mount={props.selectMount} />
                  </Select>
                </ItemActions>
              </Item>
              <ProviderModelDefaultRows editor={editor} defaults={current()} selectMount={props.selectMount} />
            </ItemGroup>
          </SettingsSection>
          <SettingsSection title={i18n.t("settings.models.quotaFallback.title")}>
            <ItemGroup class="settings-modal-card">
              <SwitchField
                data-settings-row="settings.models.quotaFallback.title"
                checked={current().quotaFallback}
                onChange={(checked) => void save({ quotaFallback: checked })}
                label={i18n.t("settings.models.quotaFallback.title")}
                description={
                  <span title={i18n.t("settings.models.quotaFallback.details")}>
                    {i18n.t("settings.models.quotaFallback.description")}
                  </span>
                }
              />
            </ItemGroup>
          </SettingsSection>
          <Show when={editor.state.saveFailed}>
            <Alert tone="danger" role="alert">
              <AlertIcon>
                <TriangleAlert aria-hidden="true" />
              </AlertIcon>
              <AlertContent>
                <AlertDescription>{i18n.t("settings.models.saveFailed")}</AlertDescription>
              </AlertContent>
            </Alert>
          </Show>
        </>
      )}
    </Show>
  );
}
