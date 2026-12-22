import { createMarionLogger } from "@marion/logging";
import type { UtilityProcess } from "electron";

const logger = createMarionLogger("helper-process");

export function logHelperProcessErrors(child: Pick<UtilityProcess, "on">, helper: string): void {
  child.on("error", (type, location) => {
    logger.error("A helper process had a fatal error.", { helper, type, location });
  });
}
