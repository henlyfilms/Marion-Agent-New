import { DatabaseSync } from "node:sqlite";
import { parentPort, workerData } from "node:worker_threads";
import { type HostAnalyticsInput, parseHostAnalyticsInput } from "@marion/contracts/ipc";
import { isDynamicRecord } from "@marion/contracts/runtime-values";
import { type AssumedUsageBilling, isUsageBillingKind } from "@marion/contracts/usage-pricing";
import { UsagePriceCatalog } from "../agent/usage-price-catalog";
import { readUsageReport } from "./usage-report";

const BUSY_TIMEOUT_MS = 5_000;

function readAssumedBilling(value: unknown): AssumedUsageBilling {
  if (!isDynamicRecord(value)) return {};
  return Object.fromEntries(
    Object.entries(value).flatMap(([provider, kind]) => (isUsageBillingKind(kind) ? [[provider, kind]] : [])),
  );
}

function readRequest(value: unknown): {
  databasePath: string;
  priceDirectory: string | null;
  assumedBilling: AssumedUsageBilling;
  input: HostAnalyticsInput;
} {
  if (!isDynamicRecord(value) || typeof value.databasePath !== "string")
    throw new Error("The usage report worker received no database path.");
  return {
    databasePath: value.databasePath,
    priceDirectory: typeof value.priceDirectory === "string" ? value.priceDirectory : null,
    assumedBilling: readAssumedBilling(value.assumedBilling),
    input: parseHostAnalyticsInput(value.input),
  };
}

const request = readRequest(workerData);
const connection = new DatabaseSync(request.databasePath, { readOnly: true });
try {
  connection.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
  parentPort?.postMessage(
    readUsageReport(
      connection,
      request.input,
      new UsagePriceCatalog(request.priceDirectory).readNow(),
      request.assumedBilling,
    ),
  );
} finally {
  connection.close();
}
