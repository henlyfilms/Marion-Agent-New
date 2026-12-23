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

/** Files that hold keys or passwords. They never leave their computer. */
export const isPrivateFile = (file: string) =>
  file.split("/").some((name) => {
    const lower = name.toLowerCase();
    if (PRIVATE_NAMES.has(lower)) return true;
    if (/^\.env(?:\..+)?$/u.test(lower)) return !/\.(?:example|sample|template)$/u.test(lower);
    return /\.(?:pem|key|p12|pfx|keystore|jks)$/u.test(lower);
  });
