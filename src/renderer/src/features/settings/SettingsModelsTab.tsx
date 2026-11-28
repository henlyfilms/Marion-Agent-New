import {
  type AgentReasoningEffort,
  agentProviderName,
  type ClientAgentModelOption,
  MODEL_DEFAULT_PROVIDERS,
  type ModelDefaultProvider,
  type ModelDefaults,
  type ModelDefaultsChange,
  modelLabelOrId,
} from "@openbot/contracts/ipc";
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
} from "@openbot/ui";
import { createSignal, For, onSettled, Show } from "solid-js";
import { useI18n } from "../../i18n-context";
import { EFFORT_LABEL } from "./model-defaults-view";
import { settingsPort } from "./settings-port";

const FALLBACK_EFFORTS: readonly AgentReasoningEffort[] = ["low", "medium", "high"];

export interface SettingsModelsTabProps {
  selectMount?: HTMLElement | undefined;
}

export function SettingsModelsTab(props: SettingsModelsTabProps) {
  const i18n = useI18n();
  const [defaults, setDefaults] = createSignal<ModelDefaults | null>(null);
  const [models, setModels] = createSignal<readonly ClientAgentModelOption[]>([]);
  const [saveFailed, setSaveFailed] = createSignal(false);

  onSettled(() => {
    let active = true;
    const port = settingsPort();
    void port.getModelDefaults().then((loaded) => {
      if (active) setDefaults(loaded);
    });
    void port.agent
      .listModels()
      .then((listed) => {
        if (active) setModels(listed);
      })
      .catch(() => undefined);
    const unsubscribe = port.onModelDefaults((next) => setDefaults(next));
    return () => {
      active = false;
      unsubscribe();
    };
  });

  async function save(change: ModelDefaultsChange): Promise<void> {
    try {
      setDefaults(await settingsPort().setModelDefaults(change));
      setSaveFailed(false);
    } catch {
      setSaveFailed(true);
    }
  }

  const providerModels = (provider: ModelDefaultProvider, current: string): string[] => {
    const listed = models()
      .filter((model) => model.provider === provider)
      .map((model) => model.id);
    return listed.includes(current) ? listed : [current, ...listed];
  };

  const modelName = (provider: ModelDefaultProvider, id: string): string =>
    modelLabelOrId(id, models().find((model) => model.provider === provider && model.id === id)?.name);

  const efforts = (provider: ModelDefaultProvider, id: string, current: AgentReasoningEffort) => {
    const supported =
      models().find((model) => model.provider === provider && model.id === id)?.supportedReasoningEfforts ??
      FALLBACK_EFFORTS;
    return supported.includes(current) ? [...supported] : [current, ...supported];
  };

  return (
    <Show when={defaults()}>
      {(current) => (
        <>
          <SettingsSection title={i18n.t("settings.tab.models.title")}>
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
              <For each={[...MODEL_DEFAULT_PROVIDERS]}>
                {(provider) => {
                  const entry = () => current().providers[provider];
                  const name = agentProviderName(provider);
                  return (
                    <Item data-settings-row="settings.models.provider.title" class="settings-modal-row">
                      <ItemContent>
                        <ItemTitle>{i18n.t("settings.models.provider.title", { provider: name })}</ItemTitle>
                        <ItemDescription>
                          {i18n.t("settings.models.provider.description", { provider: name })}
                        </ItemDescription>
                      </ItemContent>
                      <ItemActions>
                        <Select<string>
                          class="settings-modal-select"
                          options={providerModels(provider, entry().model)}
                          value={entry().model}
                          onChange={(model) => model && void save({ providers: { [provider]: { model } } })}
                          placement="bottom-end"
                          itemComponent={(itemProps) => (
                            <SelectItem item={itemProps.item}>
                              {modelName(provider, itemProps.item.rawValue)}
                            </SelectItem>
                          )}
                        >
                          <SelectTrigger size="sm" aria-label={`${name} ${i18n.t("settings.models.model")}`}>
                            <SelectValue<string>>{(state) => modelName(provider, state.selectedOption())}</SelectValue>
                          </SelectTrigger>
                          <SelectContent mount={props.selectMount} />
                        </Select>
                        <Select<AgentReasoningEffort>
                          class="settings-modal-select"
                          options={efforts(provider, entry().model, entry().effort)}
                          value={entry().effort}
                          onChange={(effort) => effort && void save({ providers: { [provider]: { effort } } })}
                          placement="bottom-end"
                          itemComponent={(itemProps) => (
                            <SelectItem item={itemProps.item}>
                              {i18n.t(EFFORT_LABEL[itemProps.item.rawValue])}
                            </SelectItem>
                          )}
                        >
                          <SelectTrigger size="sm" aria-label={`${name} ${i18n.t("settings.models.effort")}`}>
                            <SelectValue<AgentReasoningEffort>>
                              {(state) => i18n.t(EFFORT_LABEL[state.selectedOption()])}
                            </SelectValue>
                          </SelectTrigger>
                          <SelectContent mount={props.selectMount} />
                        </Select>
                      </ItemActions>
                    </Item>
                  );
                }}
              </For>
            </ItemGroup>
          </SettingsSection>
          <SettingsSection title={i18n.t("settings.models.quotaFallback.title")}>
            <ItemGroup class="settings-modal-card">
              <SwitchField
                data-settings-row="settings.models.quotaFallback.title"
                checked={current().quotaFallback}
                onChange={(checked) => void save({ quotaFallback: checked })}
                label={i18n.t("settings.models.quotaFallback.title")}
                description={i18n.t("settings.models.quotaFallback.description")}
              />
            </ItemGroup>
          </SettingsSection>
          <Show when={saveFailed()}>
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
