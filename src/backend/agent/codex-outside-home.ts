import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { parse as parseToml, stringify as stringifyToml, type TomlTable } from "smol-toml";

export const CODEX_OUTSIDE_HOMES = "outside-chat-codex";

const SHARED_SIGN_IN_FILES = ["auth.json", "auth.lock"] as const;
const PRIVATE_FILES = ["AGENTS.md", "AGENTS.override.md", "hooks.json", "config.toml.bak"] as const;
const PRIVATE_FOLDERS = ["skills", "memories", "rules", "plugins", "prompts"] as const;
const MODEL_KEYS = new Set([
  "model",
  "model_provider",
  "model_providers",
  "model_reasoning_effort",
  "model_reasoning_summary",
  "model_verbosity",
  "service_tier",
  "openai_base_url",
  "chatgpt_base_url",
  "forced_login_method",
  "forced_chatgpt_workspace_id",
  "cli_auth_credentials_store",
  "preferred_auth_method",
]);
const PROVIDER_SECRET_KEYS = new Set(["experimental_bearer_token"]);

export class CodexOutsideHomeUnavailable extends Error {
  override readonly name = "CodexOutsideHomeUnavailable";
}

export function codexOutsideHomePath(root: string, sourceHome: string): string {
  const digest = createHash("sha256").update(resolve(sourceHome)).digest("hex").slice(0, 16);
  return join(root, digest);
}

export function prepareCodexOutsideHome(root: string, sourceHome: string): string {
  const source = resolve(sourceHome);
  for (const name of SHARED_SIGN_IN_FILES)
    if (!existsSync(join(source, name))) throw new CodexOutsideHomeUnavailable(name);
  const home = codexOutsideHomePath(root, source);
  mkdirSync(home, { recursive: true, mode: 0o700 });
  chmodSync(home, 0o700);
  for (const name of PRIVATE_FILES) rmSync(join(home, name), { force: true });
  for (const name of PRIVATE_FOLDERS) rmSync(join(home, name), { recursive: true, force: true });
  for (const name of SHARED_SIGN_IN_FILES) linkSignInFile(join(home, name), join(source, name));
  writeModelConfig(home, join(source, "config.toml"));
  return home;
}

function linkSignInFile(link: string, target: string): void {
  const current = lstatSync(link, { throwIfNoEntry: false });
  if (current?.isSymbolicLink() && readlinkSync(link) === target) return;
  if (current) rmSync(link, { recursive: true, force: true });
  symlinkSync(target, link);
}

function writeModelConfig(home: string, sourceConfig: string): void {
  const text = existsSync(sourceConfig) ? readFileSync(sourceConfig, "utf8") : "";
  const kept = modelSettings(text.trim() ? parseToml(text) : {});
  const target = join(home, "config.toml");
  const staged = `${target}.${process.pid}.tmp`;
  writeFileSync(staged, stringifyToml(kept), { mode: 0o600 });
  renameSync(staged, target);
}

export function modelSettings(config: TomlTable): TomlTable {
  const kept: TomlTable = {};
  for (const [key, value] of Object.entries(config)) {
    if (!MODEL_KEYS.has(key)) continue;
    kept[key] = key === "model_providers" && isTable(value) ? withoutProviderSecrets(value) : value;
  }
  const profileName = typeof config.profile === "string" ? config.profile : null;
  const profiles = isTable(config.profiles) ? config.profiles : null;
  const profile = profileName && profiles ? profiles[profileName] : undefined;
  if (isTable(profile))
    for (const [key, value] of Object.entries(profile))
      if (MODEL_KEYS.has(key) && key !== "model_providers") kept[key] = value;
  return kept;
}

function withoutProviderSecrets(providers: TomlTable): TomlTable {
  const result: TomlTable = {};
  for (const [name, provider] of Object.entries(providers)) {
    if (!isTable(provider)) continue;
    result[name] = Object.fromEntries(Object.entries(provider).filter(([key]) => !PROVIDER_SECRET_KEYS.has(key)));
  }
  return result;
}

function isTable(value: unknown): value is TomlTable {
  return typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Date);
}
