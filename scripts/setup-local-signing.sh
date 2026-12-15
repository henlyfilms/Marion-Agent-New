#!/bin/bash
set -euo pipefail
umask 077

IDENTITY_NAME="Marion Agent Local Signer"
KEYCHAIN="${MARION_SIGNING_KEYCHAIN:-$HOME/Library/Keychains/login.keychain-db}"
SKIP_TRUST="${MARION_SIGNING_SKIP_TRUST:-0}"
MODE="${1:-setup}"

certificate_count() {
  security find-certificate -a -c "$IDENTITY_NAME" -Z "$KEYCHAIN" 2>/dev/null | grep -c '^SHA-1 hash:' || true
}

certificate_fingerprint() {
  security find-certificate -c "$IDENTITY_NAME" -Z "$KEYCHAIN" 2>/dev/null | awk '/^SHA-1 hash:/ { print $3; exit }'
}

has_identity() {
  security find-identity -p codesigning "$KEYCHAIN" 2>/dev/null | grep -F "\"$IDENTITY_NAME\"" >/dev/null
}

is_trusted() {
  security find-identity -v -p codesigning "$KEYCHAIN" 2>/dev/null | grep -F "\"$IDENTITY_NAME\"" >/dev/null
}

signing_state() {
  if ! has_identity; then
    echo missing
  elif is_trusted; then
    echo ready
  else
    echo untrusted
  fi
}

print_status() {
  echo "state=$(signing_state)"
  echo "identity=$IDENTITY_NAME"
  echo "fingerprint=$(certificate_fingerprint)"
  echo "keychain=$KEYCHAIN"
}

create_identity() {
  local folder="$1"
  local password
  password="$(openssl rand -hex 24)"
  cat >"$folder/openssl.cnf" <<EOF
[req]
distinguished_name = name
x509_extensions = code_signing
prompt = no
[name]
CN = $IDENTITY_NAME
[code_signing]
basicConstraints = critical, CA:false
keyUsage = critical, digitalSignature
extendedKeyUsage = critical, codeSigning
subjectKeyIdentifier = hash
EOF
  openssl req -x509 -newkey rsa:2048 -sha256 -days 3650 -nodes \
    -keyout "$folder/key.pem" -out "$folder/certificate.pem" -config "$folder/openssl.cnf" 2>/dev/null
  openssl pkcs12 -export -inkey "$folder/key.pem" -in "$folder/certificate.pem" -out "$folder/identity.p12" \
    -name "$IDENTITY_NAME" -passout "pass:$password" \
    -keypbe PBE-SHA1-3DES -certpbe PBE-SHA1-3DES -macalg sha1
  security import "$folder/identity.p12" -k "$KEYCHAIN" -P "$password" -T /usr/bin/codesign >/dev/null
  rm -f "$folder/key.pem" "$folder/identity.p12"
}

trust_identity() {
  local folder="$1"
  security find-certificate -c "$IDENTITY_NAME" -p "$KEYCHAIN" >"$folder/trust.pem"
  echo "macOS now asks you to confirm the certificate trust change (Touch ID or password)."
  security add-trusted-cert -r trustRoot -p codeSign -k "$KEYCHAIN" "$folder/trust.pem"
}

probe_signature() {
  local folder="$1"
  local fingerprint
  fingerprint="$(certificate_fingerprint)"
  cp /usr/bin/true "$folder/probe"
  echo "macOS may now ask to let codesign use the key. Type the login password and select Always Allow."
  /usr/bin/codesign --force --sign "$fingerprint" --keychain "$KEYCHAIN" --timestamp=none "$folder/probe"
  /usr/bin/codesign --verify --strict "$folder/probe"
}

case "$MODE" in
  status)
    print_status
    exit 0
    ;;
  setup) ;;
  *)
    echo "Usage: scripts/setup-local-signing.sh [setup|status]" >&2
    exit 64
    ;;
esac

if [ "$(uname -s)" != "Darwin" ]; then
  echo "The local signing certificate is for macOS only." >&2
  exit 1
fi

if [ "$(certificate_count)" -gt 1 ]; then
  echo "More than one \"$IDENTITY_NAME\" certificate is in $KEYCHAIN. Delete the extra ones in Keychain Access, then run this again." >&2
  exit 1
fi

work_folder="$(mktemp -d "${TMPDIR:-/tmp}/marion-local-signing.XXXXXX")"
trap 'rm -rf "$work_folder"' EXIT

if ! has_identity; then
  create_identity "$work_folder"
fi

if [ "$SKIP_TRUST" != "1" ] && ! is_trusted; then
  trust_identity "$work_folder"
fi

probe_signature "$work_folder"
print_status
