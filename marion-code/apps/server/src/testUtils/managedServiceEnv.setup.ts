import { SERVICE_LAUNCHER_CONTEXT_ENV } from "../cloud/serviceProtocol.ts";

// Agents inside a managed Marion Code service inherit its home and launcher context; CI has neither.
for (const name of [
  "MARION_CODE_HOME",
  "MARION_CODE_BOOT_SERVICE_UNIT",
  SERVICE_LAUNCHER_CONTEXT_ENV,
]) {
  delete process.env[name];
}
