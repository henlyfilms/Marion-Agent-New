import { Alert, AlertContent, AlertDescription, AlertIcon, TriangleAlert } from "@marion/ui";
import { createSignal, Show } from "solid-js";
import { PhoneAccessSection } from "./PhoneAccessSection";

export function SettingsPhoneTab() {
  const [error, setError] = createSignal<string | null>(null);
  return (
    <>
      <PhoneAccessSection onError={setError} />
      <Show when={error()}>
        {(message) => (
          <Alert tone="danger" role="alert">
            <AlertIcon>
              <TriangleAlert aria-hidden="true" />
            </AlertIcon>
            <AlertContent>
              <AlertDescription>{message()}</AlertDescription>
            </AlertContent>
          </Alert>
        )}
      </Show>
    </>
  );
}
