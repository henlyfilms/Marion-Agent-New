import { Alert, AlertContent, AlertDescription, AlertIcon, ItemGroup, TriangleAlert } from "@marion/ui";
import { useText } from "@marion/ui/text";
import type { JSX } from "@solidjs/web";
import { Show } from "solid-js";
import { createModelDefaultsEditor, ProviderModelDefaultRows } from "./ProviderModelDefaults";

export function BuilderModelsPane(props: { resizer?: JSX.Element }) {
  const { t } = useText();
  const editor = createModelDefaultsEditor();
  return (
    <aside
      id="builder-models-panel"
      class="browser-panel side-panel-form-pane"
      aria-label={t("conversation.sidePanel.pane.builders")}
    >
      {props.resizer}
      <div class="side-panel-form-pane-scroll">
        <p class="side-panel-form-pane-note">{t("conversation.sidePanel.builders.description")}</p>
        <p class="side-panel-form-pane-note">{t("settings.models.builderNoteDetails")}</p>
        <Show when={editor.state.defaults}>
          {(defaults) => (
            <ItemGroup class="settings-modal-card">
              <ProviderModelDefaultRows editor={editor} defaults={defaults()} compact builder />
            </ItemGroup>
          )}
        </Show>
        <Show when={editor.state.saveFailed}>
          <Alert tone="danger" role="alert">
            <AlertIcon>
              <TriangleAlert aria-hidden="true" />
            </AlertIcon>
            <AlertContent>
              <AlertDescription>{t("settings.models.saveFailed")}</AlertDescription>
            </AlertContent>
          </Alert>
        </Show>
      </div>
    </aside>
  );
}
