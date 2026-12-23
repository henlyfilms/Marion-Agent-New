const PRIVATE_NAMES = new Set([
  ".aws",
  ".azure",
  ".boto",
  ".credentials.json",
  ".dev.vars",
  ".dockercfg",
  ".envrc",
  ".git-credentials",
  ".gnupg",
  ".htpasswd",
  ".kube",
  ".my.cnf",
  ".netrc",
  ".npmrc",
  ".pgpass",
  ".pypirc",
  ".s3cfg",
  ".ssh",
  ".terraformrc",
  ".vault-token",
  ".yarnrc.yml",
  "_netrc",
  "auth.json",
  "cookies.txt",
  "id_dsa",
  "id_ecdsa",
  "id_ed25519",
  "id_rsa",
  "kubeconfig",
  "token.json",
  "wp-config.php",
]);

const PRIVATE_PATTERNS = [
  /\.(?:pem|key|p8|p12|pfx|ppk|keystore|jks|kdbx|ovpn|tfstate|tfvars)$/u,
  /\.tfstate\.backup$/u,
  /^(?:.*[._-])?(?:credentials?|secrets?)\.(?:json|ya?ml|toml|ini|txt|properties|env)$/u,
  /^(?:.*[._-])?(?:service[._-]?account|client[._-]?secret)(?:[._-].*)?\.json$/u,
  /^.*firebase-adminsdk.*\.json$/u,
];
const PRIVATE_PATHS = [
  /(?:^|\/)\.config\/(?:gcloud|gh|glab-cli|op|rclone)(?:\/|$)/u,
  /(?:^|\/)\.docker\/config\.json$/u,
  /(?:^|\/)credentials$/u,
];
const EXAMPLE = /[._-](?:example|sample|template|dist)(?:\.|$)/u;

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

const PRIVATE_NAME_SHAPES = [/^\.env(?:\..+)?$/u, /\.env(?:\.local)?$/u, ...PRIVATE_PATTERNS];

/** Files that hold keys or passwords. They never leave their computer. */
export const isPrivateFile = (file: string) => {
  const lower = file.toLowerCase().replace(/\/$/u, "");
  return (
    PRIVATE_PATHS.some((shape) => shape.test(lower)) ||
    lower
      .split("/")
      .some(
        (name) =>
          PRIVATE_NAMES.has(name) ||
          (!EXAMPLE.test(name) && PRIVATE_NAME_SHAPES.some((shape) => shape.test(name))),
      )
  );
};
