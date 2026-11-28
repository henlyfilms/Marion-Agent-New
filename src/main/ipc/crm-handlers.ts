import type { CrmActor } from "@openbot/contracts/ipc";
import { Effect } from "effect";
import type { CrmPeopleOperations } from "../../backend/crm/crm-handle";
import {
  parseCrmActivityPage,
  parseCrmChange,
  parseCrmCustomerPage,
  parseCrmPaymentPage,
  parseCrmSettings,
  parseCrmSource,
  parseCrmSourceConnect,
} from "./crm-inputs";
import type { IpcGroupHandlers } from "./define-ipc-group";
import { scopedHandler, scopedQueryHandler } from "./scoped-handler";

interface CrmIpcDependencies {
  crm: CrmPeopleOperations;
}

const LOCAL_PERSON: CrmActor = { kind: "person", id: null, name: null };

export function crmIpcHandlers({ crm }: CrmIpcDependencies): Pick<IpcGroupHandlers, "crm"> {
  return {
    crm: {
      overview: scopedQueryHandler(() => Effect.runPromise(crm.overview())),
      customers: scopedHandler(parseCrmCustomerPage, (input) => Effect.runPromise(crm.customers(input))),
      payments: scopedHandler(parseCrmPaymentPage, (input) => Effect.runPromise(crm.payments(input))),
      activity: scopedHandler(parseCrmActivityPage, (input) => Effect.runPromise(crm.activity(input))),
      apply: scopedHandler(parseCrmChange, (change) => Effect.runPromise(crm.apply(change, LOCAL_PERSON))),
      sourceConnect: scopedHandler(parseCrmSourceConnect, (input) => Effect.runPromise(crm.sourceConnect(input))),
      sourceDisconnect: scopedHandler(parseCrmSource, (input) => Effect.runPromise(crm.sourceDisconnect(input))),
      sourceSync: scopedHandler(parseCrmSource, (input) => Effect.runPromise(crm.sourceSync(input))),
      settings: scopedQueryHandler(() => Effect.runPromise(crm.settings())),
      setSettings: scopedHandler(parseCrmSettings, (input) => Effect.runPromise(crm.setSettings(input))),
    },
  };
}
