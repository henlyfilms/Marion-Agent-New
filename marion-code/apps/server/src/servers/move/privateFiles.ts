const PRIVATE_NAMES = new Set([
  ".aws",
  ".git-credentials",
  ".gnupg",
  ".netrc",
  ".npmrc",
  ".pypirc",
  ".ssh",
  "auth.json",
  "credentials.json",
  "id_ed25519",
  "id_ecdsa",
  "id_rsa",
]);

const REBUILT_NAMES = new Set([
  ".cache",
  ".ds_store",
  ".gradle",
  ".mypy_cache",
  ".next",
  ".nuxt",
  ".pytest_cache",
  ".ruff_cache",
  ".svelte-kit",
  ".turbo",
  ".venv",
  "__pycache__",
  "build",
  "coverage",
  "dist",
  "node_modules",
  "out",
  "target",
  "thumbs.db",
  "venv",
]);

/** Ignored files that a project makes again by itself, so nobody misses them. */
export const isRebuiltFile = (file: string) => {
  const name = file.replace(/\/$/u, "").split("/").at(-1)!.toLowerCase();
  return REBUILT_NAMES.has(name) || /\.(?:log|pyc|tsbuildinfo)$/u.test(name);
};

export const PRIVATE_REASON = "It can hold keys or passwords.";

/** Files that hold keys or passwords. They never leave their computer. */
export const isPrivateFile = (file: string) =>
  file.split("/").some((name) => {
    const lower = name.toLowerCase();
    if (PRIVATE_NAMES.has(lower)) return true;
    if (/^\.env(?:\..+)?$/u.test(lower)) return !/\.(?:example|sample|template)$/u.test(lower);
    return /\.(?:pem|key|p12|pfx|keystore|jks)$/u.test(lower);
  });
