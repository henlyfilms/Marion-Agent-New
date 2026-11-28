import { readFileSync } from "node:fs";
import { devNull } from "node:os";
import { join } from "node:path";
import { config } from "@dotenvx/dotenvx";
import { readDevelopmentState } from "./development-secrets";

const LOCAL_IDENTITY_KEYS = [
  "REMOTE_TICKET_PRIVATE_JWK",
  "REMOTE_TICKET_PUBLIC_JWKS",
  "REMOTE_AUTH_WEBHOOK_SECRET",
  "SITE_REPORT_HASH_SECRET",
  "COMPANY_SIGN_IN_SECRET",
  "SKILLS_ADMIN_TOKEN",
] as const;

const MANUAL_TEST_KEYS = new Set(["INCEPTION_API_KEY", "DEV_TEST_GMAIL_ADDRESS", "DEV_TEST_GMAIL_PASSWORD"]);

export function withoutDecryptionKeys(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(environment).filter(([key]) => !key.startsWith("DOTENV_")));
}

export async function loadSharedDevelopmentEnvironment(
  projectRoot: string,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<Record<string, string>> {
  const privateKey = environment.DOTENV_PRIVATE_KEY_DEV;
  if (!privateKey?.trim()) return {};
  const values = await decryptEnvironment(
    join(projectRoot, "apps/auth-api/.env.dev"),
    { DOTENV_PRIVATE_KEY_DEV: privateKey },
    "Cannot decrypt shared development settings. Check the development key.",
  );
  return Object.fromEntries(Object.entries(values).filter(([key]) => !MANUAL_TEST_KEYS.has(key)));
}

async function decryptEnvironment(
  path: string,
  keys: Record<string, string>,
  message: string,
): Promise<Record<string, string>> {
  try {
    const values = { ...keys };
    const result = await config({
      envs: [{ type: "env", value: readFileSync(path, "utf8") }],
      processEnv: values,
      envKeysFile: devNull,
      strict: true,
      quiet: true,
      noArmor: true,
      noNative: true,
      no1Password: true,
      noBitwarden: true,
    });
    if (result.error || Object.values(values).some((value) => value.startsWith("encrypted:"))) throw new Error(message);
    return Object.fromEntries(Object.entries(values).filter(([key]) => !key.startsWith("DOTENV_")));
  } catch {
    throw new Error(message);
  }
}

export async function loadDevelopmentEnvironment(
  projectRoot: string,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<NodeJS.ProcessEnv> {
  const state = readDevelopmentState(projectRoot);
  const shared = await loadSharedDevelopmentEnvironment(projectRoot, environment);
  for (const key of LOCAL_IDENTITY_KEYS) delete shared[key];
  return withoutDecryptionKeys({
    ...state.defaults,
    ...shared,
    ...state.overrides,
    ...definedEnvironment(environment),
  });
}

function definedEnvironment(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(environment).filter(([, value]) => value !== undefined));
}

export function requireDevelopmentValues(environment: NodeJS.ProcessEnv, names: string[]): void {
  const missing = names.filter((name) => !environment[name]?.trim() || environment[name]?.startsWith("encrypted:"));
  if (missing.length) throw new Error(`Missing development settings: ${missing.join(", ")}.`);
}

const ACCOUNT_SETTINGS =
  /^(?:STRIPE_|BOAT_|HOSTED_SERVERS_|HOSTED_SERVER_TEMPLATE$|EMAIL_|SITE_REPORT_HASH_SECRET$|COMPANY_SIGN_IN_SECRET$|SKILLS_ADMIN_TOKEN$|APNS_|FCM_|GITHUB_APP_|GITHUB_WEBHOOK_SECRET$|SLACK_|DISCORD_|TELEGRAM_|REMOTE_TICKET_|REMOTE_AUTH_WEBHOOK_SECRET$|OPENPANEL_)/u;

export function developmentChildEnvironment(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const child = withoutDecryptionKeys(environment);
  for (const key of Object.keys(child)) if (ACCOUNT_SETTINGS.test(key)) delete child[key];
  return child;
}
