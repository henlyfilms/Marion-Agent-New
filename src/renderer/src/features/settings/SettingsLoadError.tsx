import { Alert, AlertActions, AlertContent, AlertDescription, AlertIcon, Button, TriangleAlert } from "@marion/ui";
import { useI18n } from "../../i18n-context";

export function SettingsLoadError(props: { message: string; onRetry: () => void }) {
  const i18n = useI18n();
  return (
    <Alert tone="danger" role="alert">
      <AlertIcon>
        <TriangleAlert aria-hidden="true" />
      </AlertIcon>
      <AlertContent>
        <AlertDescription>{props.message}</AlertDescription>
      </AlertContent>
      <AlertActions>
        <Button type="button" variant="outline" size="sm" onClick={() => props.onRetry()}>
          {i18n.t("common.tryAgain")}
        </Button>
      </AlertActions>
    </Alert>
  );
}
