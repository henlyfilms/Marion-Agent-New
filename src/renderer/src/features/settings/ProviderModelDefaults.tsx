import {
  type AgentReasoningEffort,
  agentProviderName,
  type ClientAgentModelOption,
  DEFAULT_MODEL_DEFAULTS,
  MODEL_DEFAULT_PROVIDERS,
  type ModelDefaultProvider,
  type ModelDefaults,
  type ModelDefaultsChange,
  modelLabelOrId,
} from "@marion/contracts/ipc";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@marion/ui";
import { useText } from "@marion/ui/text";
import { createStore, For, Show } from "solid-js";
import { builderTakesEffort, EFFORT_LABEL } from "./model-defaults-view";
import { settingsPort } from "./settings-port";
import { whileSettingsTabActive } from "./settings-tab-activity";

const FALLBACK_EFFORTS: readonly AgentReasoningEffort[] = ["low", "medium", "high"];

interface ModelDefaultsEditorState {
  defaults: ModelDefaults | null;
  models: readonly ClientAgentModelOption[];
  saveFailed: boolean;
}

export interface ModelDefaultsEditor {
  readonly state: ModelDefaultsEditorState;
  save: (change: ModelDefaultsChange) => Promise<void>;
}

export function createModelDefaultsEditor(): ModelDefaultsEditor {
  const [state, setState] = createStore<ModelDefaultsEditorState>({ defaults: null, models: [], saveFailed: false });
  whileSettingsTabActive(() => {
    let active = true;
    const port = settingsPort();
    void port
      .getModelDefaults()
      .then((loaded) => {
        if (active)
          setState((draft) => {
            draft.defaults = loaded;
          });
      })
      .catch(() => undefined);
    void port.agent
      .listModels()
      .then((listed) => {
        if (active)
          setState((draft) => {
            draft.models = listed;
          });
      })
      .catch(() => undefined);
    const unsubscribe = port.onModelDefaults((next) =>
      setState((draft) => {
        draft.defaults = next;
      }),
    );
    return () => {
      active = false;
      unsubscribe();
    };
  });
  async function save(change: ModelDefaultsChange): Promise<void> {
    try {
      const saved = await settingsPort().setModelDefaults(change);
      setState((draft) => {
        draft.defaults = saved;
        draft.saveFailed = false;
      });
    } catch {
      setState((draft) => {
        draft.saveFailed = true;
      });
    }
  }
  return { state, save };
}

export function ProviderModelDefaultRows(props: {
  editor: ModelDefaultsEditor;
  defaults: ModelDefaults;
  selectMount?: HTMLElement | undefined;
  compact?: boolean | undefined;
  builder?: boolean | undefined;
}) {
  const { t } = useText();
  const models = () => props.editor.state.models;
  const providerModels = (provider: ModelDefaultProvider, current: string): string[] => {
    const listed = models()
      .filter((model) => model.provider === provider)
      .map((model) => model.id);
    const unlisted = new Set([DEFAULT_MODEL_DEFAULTS.providers[provider].model, current]);
    for (const id of listed) unlisted.delete(id);
    return [...unlisted, ...listed];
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
    <For each={[...MODEL_DEFAULT_PROVIDERS]}>
      {(provider) => {
        const entry = () => props.defaults.providers[provider];
        const name = agentProviderName(provider);
        const showsEffort = () => props.builder !== true || builderTakesEffort(provider);
        return (
          <Item
            data-settings-row="settings.models.provider.title"
            class={["settings-modal-row", { "provider-model-default-compact": props.compact === true }]}
          >
            <ItemContent>
              <ItemTitle>{t("settings.models.provider.title", { provider: name })}</ItemTitle>
              <ItemDescription hidden={props.compact === true}>
                {t("settings.models.provider.description", { provider: name })}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <Select<string>
                class="settings-modal-select"
                options={providerModels(provider, entry().model)}
                value={entry().model}
                onChange={(model) => model && void props.editor.save({ providers: { [provider]: { model } } })}
                placement="bottom-end"
                itemComponent={(itemProps) => (
                  <SelectItem item={itemProps.item}>{modelName(provider, itemProps.item.rawValue)}</SelectItem>
                )}
              >
                <SelectTrigger size="sm" aria-label={`${name} ${t("settings.models.model")}`}>
                  <SelectValue<string>>{(state) => modelName(provider, state.selectedOption())}</SelectValue>
                </SelectTrigger>
                <SelectContent mount={props.selectMount} />
              </Select>
              <Show when={showsEffort()}>
                <Select<AgentReasoningEffort>
                  class="settings-modal-select"
                  options={efforts(provider, entry().model, entry().effort)}
                  value={entry().effort}
                  onChange={(effort) => effort && void props.editor.save({ providers: { [provider]: { effort } } })}
                  placement="bottom-end"
                  itemComponent={(itemProps) => (
                    <SelectItem item={itemProps.item}>{t(EFFORT_LABEL[itemProps.item.rawValue])}</SelectItem>
                  )}
                >
                  <SelectTrigger size="sm" aria-label={`${name} ${t("settings.models.effort")}`}>
                    <SelectValue<AgentReasoningEffort>>
                      {(state) => t(EFFORT_LABEL[state.selectedOption()])}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent mount={props.selectMount} />
                </Select>
              </Show>
            </ItemActions>
          </Item>
        );
      }}
    </For>
  );
}
