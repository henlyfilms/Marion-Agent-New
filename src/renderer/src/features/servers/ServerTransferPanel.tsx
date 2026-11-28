import type { AgentProviderId } from "@openbot/contracts/agent-providers";
import { InstanceTransferView } from "@openbot/ui/features/transfer/InstanceTransferView";
import { createServerTransferStore, type ServerTransferCalls } from "./server-transfer-store";

export interface ServerTransferOptions {
  onSignIn?: ((provider: AgentProviderId) => void) | undefined;
  history?: boolean;
  fullCopy?: boolean;
  calls?: ServerTransferCalls;
}

export function ServerTransferPanel(props: ServerTransferOptions & { serverId: string }) {
  const store = createServerTransferStore(props.serverId, props.calls ?? window.openbot.instanceTransfer);
  return (
    <InstanceTransferView
      screen={store.state.screen}
      onScreenChange={(screen) => store.setScreen(screen)}
      summary={store.state.summary}
      exportPhase={store.state.exportPhase}
      exportFileName={store.state.exportFileName}
      exportWarnings={store.state.exportWarnings}
      exportError={store.state.exportError}
      onExport={(options) => store.exportFile(options)}
      historyAvailable={props.history}
      fullCopyAvailable={props.fullCopy}
      onShowExport={store.showExport}
      onExportAgain={() => store.exportAgain()}
      importPhase={store.state.importPhase}
      importProgress={store.state.importProgress}
      preview={store.state.preview}
      result={store.state.result}
      importError={store.state.importError}
      onChoose={() => store.choose()}
      onImport={(keys, includeSettings, includeServerPreferences) =>
        store.importFile(keys, includeSettings, includeServerPreferences)
      }
      onCancelImport={() => store.cancelImport()}
      onImportDone={() => store.importDone()}
      onSignIn={props.onSignIn}
    />
  );
}
