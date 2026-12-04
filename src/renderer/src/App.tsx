import { Toaster } from "@marion/ui";
import { AppAccessGate } from "./AppView";
import { type AppProps, AppProviders } from "./app-providers";
import { PermissionPromptHost } from "./features/permissions/PermissionPromptHost";
import { nativeBrowserPageShown, nativeBrowserPageToastOffset } from "./native-browser-page";
import { WindowAmbientMotion } from "./window-ambient-motion";

export function App(props: AppProps = {}) {
  return (
    <>
      <AppProviders
        landingPreview={props.landingPreview}
        peopleEnabled={props.peopleEnabled}
        chatWindow={props.chatWindow}
      >
        <WindowAmbientMotion>
          <AppAccessGate />
        </WindowAmbientMotion>
        <PermissionPromptHost />
      </AppProviders>
      <Toaster hidden={nativeBrowserPageShown()} offset={nativeBrowserPageToastOffset()} />
    </>
  );
}
