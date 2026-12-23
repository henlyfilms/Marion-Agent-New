import type {
  VaultImportResult,
  VaultSaveInput,
  VaultSecretRequest,
  VaultState,
  VaultTwoStepCodes,
} from "@marion/contracts/ipc";

export interface VaultCalls {
  list(): Promise<VaultState>;
  save(input: VaultSaveInput): Promise<VaultState>;
  remove(id: string): Promise<VaultState>;
  reveal(request: VaultSecretRequest): Promise<string>;
  copy(request: VaultSecretRequest): Promise<void>;
  importCsv?: (() => Promise<VaultImportResult>) | undefined;
  reset(): Promise<VaultState>;
  codes(): Promise<VaultTwoStepCodes>;
  onChanged(listener: (state: VaultState) => void): () => void;
}

export function desktopVaultCalls(onThisComputer: boolean): VaultCalls {
  const vault = () => window.marion.vault;
  return {
    list: () => vault().list(),
    save: (input) => vault().save(input),
    remove: (id) => vault().delete(id),
    reveal: (request) => vault().reveal(request),
    copy: (request) => vault().copy(request),
    importCsv: onThisComputer ? () => vault().importCsv() : undefined,
    reset: () => vault().reset(),
    codes: () => vault().codes(),
    onChanged: (listener) => vault().onChanged(listener),
  };
}
