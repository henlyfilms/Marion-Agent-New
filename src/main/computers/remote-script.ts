import { PHONE_SESSION_COOKIE, WORKING_PATH } from "../phone-access/phone-server";

export const REMOTE_HOME = ".marion-bots";
export const REMOTE_UNIT = "marion-bots.service";
export const REMOTE_BINARY = "marion-agent-server";

const START_SECONDS = 180;
const ABANDONED_COPIES = '-maxdepth 1 -name ".staging-*" -mmin +60';

export interface RemoteVersion {
  id: string;
  schema: number;
  builtAt: number;
}

const LINK_CHECK = `const fs = require("node:fs");
const link = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
process.kill(link.pid, 0);
fetch("http://127.0.0.1:" + link.port + "/", { method: "HEAD" }).then(() => process.exit(0), () => process.exit(1));`;

export const BUSY_CHECK = `const fs = require("node:fs");
const [, file, linkFile] = process.argv;
const answerOfApp = async () => {
  const link = JSON.parse(fs.readFileSync(linkFile, "utf8"));
  const answer = await fetch("http://127.0.0.1:" + link.port + "${WORKING_PATH}", {
    headers: { Cookie: "${PHONE_SESSION_COOKIE}=" + link.session },
    signal: AbortSignal.timeout(10000),
  });
  const { working } = await answer.json();
  if (typeof working !== "boolean") throw new Error("no answer");
  return working;
};
const answerOfDatabase = () => {
  if (!fs.existsSync(file)) return false;
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(file, { readOnly: true });
  const row = db.prepare("SELECT 1 FROM projection_turns WHERE completed_at IS NULL AND started_at > ? LIMIT 1").get(new Date(Date.now() - 86400000).toISOString());
  db.close();
  return row !== undefined;
};
answerOfApp().catch(answerOfDatabase).then((busy) => process.exit(busy ? 0 : 1), () => process.exit(0));`;

export function probeScript(id: string): string {
  return `set -eu
MUSL=false
if ldd --version 2>&1 | grep -qi musl; then MUSL=true; fi
TOOLS=true
for TOOL in tar gzip sha256sum flock; do command -v "$TOOL" >/dev/null 2>&1 || TOOLS=false; done
SERVICE=false
if command -v systemctl >/dev/null 2>&1 && systemctl --user show-environment >/dev/null 2>&1; then SERVICE=true; fi
INSTALLED=false
[ -f "$HOME/${REMOTE_HOME}/versions/${id}/.complete" ] && INSTALLED=true
ENGINE=false
[ -n "$(find "$HOME/${REMOTE_HOME}/versions" -maxdepth 2 -name "${REMOTE_BINARY}" 2>/dev/null | head -n 1)" ] && ENGINE=true
printf '{"system":"%s","processor":"%s","musl":%s,"tools":%s,"service":%s,"installed":%s,"engine":%s}\\n' "$(uname -s)" "$(uname -m)" "$MUSL" "$TOOLS" "$SERVICE" "$INSTALLED" "$ENGINE"
`;
}

export function unpackScript(staging: string): string {
  return [
    "set -eu",
    "umask 077",
    `VERSIONS="$HOME/${REMOTE_HOME}/versions"`,
    'mkdir -p "$VERSIONS"',
    `find "$VERSIONS" ${ABANDONED_COPIES} -exec rm -rf {} + || true`,
    `mkdir -p "$VERSIONS/${staging}"`,
    `tar -xzf - -C "$VERSIONS/${staging}" || { rm -rf "$VERSIONS/${staging}"; exit 1; }`,
  ].join("\n");
}

export function reuseScript(staging: string): string {
  return `set -eu
umask 077
VERSIONS="$HOME/${REMOTE_HOME}/versions"
NEW="$VERSIONS/${staging}"
OLD="$HOME/${REMOTE_HOME}/current"
mkdir -p "$NEW"
find "$VERSIONS" ${ABANDONED_COPIES} -exec rm -rf {} + || true
cat >"$NEW/checksums.txt"
export LC_ALL=C
if [ -f "$OLD/checksums.txt" ]; then sort "$OLD/checksums.txt" >"$NEW/.old"; else : >"$NEW/.old"; fi
sort "$NEW/checksums.txt" >"$NEW/.new"
comm -12 "$NEW/.old" "$NEW/.new" | cut -c67- >"$NEW/.same"
if [ -s "$NEW/.same" ]; then (cd "$OLD" && xargs -d '\\n' cp -al --parents -t "$NEW" <"$NEW/.same") >&2 || true; fi
while IFS= read -r FILE; do [ -f "$NEW/$FILE" ] || printf '%s\\n' "$FILE"; done <<LIST
$(cut -c67- "$NEW/.new")
LIST
rm -f "$NEW/.old" "$NEW/.new" "$NEW/.same"
`;
}

export function activateScript(version: RemoteVersion, staging: string, startSeconds = START_SECONDS): string {
  return `set -eu
umask 077
trap '' HUP PIPE
ROOT="$HOME/${REMOTE_HOME}"
VERSIONS="$ROOT/versions"
ID="${version.id}"
STAGING="$VERSIONS/${staging}"
DATA="$ROOT/userdata"
TABLES="$HOME/Marion/Shared/Data"
SAVED="$ROOT/before-update"
GOING_BACK="$ROOT/going-back"
TRYING="$ROOT/trying"
LINK="$DATA/computer-link-v1.json"
UNIT_DIR="$HOME/.config/systemd/user"
UNIT_FILE="$UNIT_DIR/${REMOTE_UNIT}"

service() { systemctl --user "$@" "${REMOTE_UNIT}" >&2; }

run_node() {
  ENGINE_HOME="$1"
  shift
  ELECTRON_RUN_AS_NODE=1 "$ENGINE_HOME/${REMOTE_BINARY}" "$@"
}

refuse_copy() {
  rm -rf "$STAGING"
  printf '%s\\n' "$1" >&2
  exit 1
}

carry_files() {
  mkdir -p "$3" || return 1
  if [ ! -d "$2" ]; then return 0; fi
  find "$2" -maxdepth 1 -type f ! -name 'computer-link-*' -exec $1 -t "$3" {} + || return 1
}

save_data() {
  carry_files "cp -p" "$DATA" "$SAVED/userdata" && carry_files "cp -p" "$TABLES" "$SAVED/tables"
}

use_version() {
  ln -sfn "versions/$1" "$ROOT/current.next"
  mv -Tf "$ROOT/current.next" "$ROOT/current"
  ACTIVE="$1"
}

active_is_newer() {
  read -r SCHEMA BUILT <"$VERSIONS/$ACTIVE/release" 2>/dev/null || return 1
  [ "$SCHEMA" -gt ${version.schema} ] || [ "$BUILT" -gt ${version.builtAt} ]
}

failed_lately() {
  [ -n "$(find "$VERSIONS/$ID/.failed" -mmin -1440 2>/dev/null)" ]
}

is_busy() {
  run_node "$VERSIONS/$ACTIVE" -e '${BUSY_CHECK}' "$DATA/marion.db" "$LINK"
}

wait_for_server() {
  WAITED=0
  until run_node "$ROOT/current" -e '${LINK_CHECK}' "$LINK" >/dev/null 2>&1; do
    WAITED=$((WAITED + 1))
    if [ "$WAITED" -ge ${startSeconds} ] || systemctl --user is-failed --quiet "${REMOTE_UNIT}"; then return 1; fi
    sleep 1
  done
}

missing_libraries() {
  ldd "$1/${REMOTE_BINARY}" 2>/dev/null | awk '/not found/ { print $1 }' | sort -u
}

add_libraries() {
  if [ -z "$(missing_libraries "$1")" ]; then return 0; fi
  if [ -d "$ROOT/current/" ]; then cp -an "$ROOT/current/"lib*.so* "$1/" 2>/dev/null || true; fi
  if [ -z "$(missing_libraries "$1")" ]; then return 0; fi
  if ! command -v apt-get >/dev/null 2>&1 || ! command -v dpkg-deb >/dev/null 2>&1; then return 1; fi
  PACKAGES="$1/packages"
  mkdir -p "$PACKAGES/files"
  for PACKAGE in libnspr4 libnss3 libatk1.0-0t64 libatk1.0-0 libatk-bridge2.0-0t64 libatk-bridge2.0-0 libatspi2.0-0t64 libatspi2.0-0 libcups2t64 libcups2 libgtk-3-0t64 libgtk-3-0 libgbm1 libasound2t64 libasound2 libxkbcommon0 libxcomposite1 libxdamage1 libxfixes3 libxrandr2 libcairo2 libpango-1.0-0; do
    if [ -z "$(missing_libraries "$1")" ]; then break; fi
    if (cd "$PACKAGES" && apt-get download "$PACKAGE") >/dev/null 2>&1; then
      dpkg-deb -x "$PACKAGES/$PACKAGE"_*.deb "$PACKAGES/files" || return 1
      find "$PACKAGES/files" -name '*.so*' -path '*lib*' -exec cp -an -t "$1" {} +
    fi
  done
  rm -rf "$PACKAGES"
  [ -z "$(missing_libraries "$1")" ]
}

write_unit() {
  mkdir -p "$UNIT_DIR" "$DATA"
  cat >"$UNIT_FILE.next" <<UNIT
[Unit]
Description=Marion Agent bots
StartLimitIntervalSec=300
StartLimitBurst=5

[Service]
Type=simple
WorkingDirectory=%h
Environment=MARION_SERVER=1
ExecStart="%h/${REMOTE_HOME}/current/${REMOTE_BINARY}" --ozone-platform=headless --disable-gpu --user-data-dir="%h/${REMOTE_HOME}/userdata"
KillMode=mixed
TimeoutStopSec=60
OOMPolicy=continue
Restart=always
RestartSec=5
RestartPreventExitStatus=78

[Install]
WantedBy=default.target
UNIT
  if cmp -s "$UNIT_FILE.next" "$UNIT_FILE" 2>/dev/null; then
    rm -f "$UNIT_FILE.next"
  else
    mv "$UNIT_FILE.next" "$UNIT_FILE"
    systemctl --user daemon-reload
  fi
}

start_again() {
  systemctl --user reset-failed "${REMOTE_UNIT}" >/dev/null 2>&1 || true
  rm -f "$LINK"
  service restart
}

finish_going_back() {
  read -r FAILED BEFORE <"$GOING_BACK" || return 1
  if [ ! -f "$ROOT/failed-update/.complete" ]; then
    carry_files mv "$DATA" "$ROOT/failed-update/userdata" || return 1
    carry_files mv "$TABLES" "$ROOT/failed-update/tables" || return 1
    : >"$ROOT/failed-update/.complete"
    sync
  fi
  carry_files mv "$SAVED/userdata" "$DATA" || return 1
  carry_files mv "$SAVED/tables" "$TABLES" || return 1
  if [ -d "$VERSIONS/$FAILED" ]; then : >"$VERSIONS/$FAILED/.failed"; fi
  use_version "$BEFORE"
  sync
  rm -f "$GOING_BACK" "$TRYING"
}

restore_version() {
  service stop || true
  service disable --quiet || return 1
  rm -rf "$ROOT/failed-update"
  echo "$1 $2" >"$GOING_BACK.next"
  sync
  mv "$GOING_BACK.next" "$GOING_BACK"
  sync
  finish_going_back
}

finish_trying() {
  read -r TRIED BEFORE <"$TRYING" || TRIED=""
  if [ -n "$TRIED" ] && [ "$(readlink "$ROOT/current")" = "versions/$TRIED" ] && [ -f "$VERSIONS/$BEFORE/.complete" ]; then
    if ! run_node "$ROOT/current" -e '${LINK_CHECK}' "$LINK" >/dev/null 2>&1; then
      start_again
      if ! wait_for_server; then restore_version "$TRIED" "$BEFORE" || return 1; fi
    fi
  fi
  rm -f "$TRYING"
}

go_back() {
  restore_version "$ID" "$PREVIOUS" || return 1
  STATE=failed
  service enable --quiet
  start_again
  wait_for_server
}

activate() {
  mkdir -p "$VERSIONS"
  exec 9>"$ROOT/install.lock"
  flock -w 240 9 || { printf 'Another installation still runs on this computer.\\n' >&2; exit 1; }
  if [ ! -f "$VERSIONS/$ID/.complete" ]; then
    (cd "$STAGING" && sha256sum --quiet -c checksums.txt) >&2 || refuse_copy 'The files did not arrive intact.'
    add_libraries "$STAGING" || refuse_copy "Libraries are missing: $(missing_libraries "$STAGING" | tr '\\n' ' ')"
    run_node "$STAGING" -e 'process.exit(0)' </dev/null >/dev/null 2>&1 || refuse_copy 'The copied app does not start.'
    echo "${version.schema} ${version.builtAt}" >"$STAGING/release"
    : >"$STAGING/.complete"
    sync
    rm -rf "$VERSIONS/$ID"
    mv "$STAGING" "$VERSIONS/$ID"
  fi
  rm -rf "$STAGING"
  find "$VERSIONS" ${ABANDONED_COPIES} -exec rm -rf {} + || true

  if [ -f "$GOING_BACK" ]; then
    service stop || true
    finish_going_back || { printf 'The app could not go back to the version before.\\n' >&2; exit 1; }
  fi
  if [ -f "$TRYING" ]; then
    finish_trying || { printf 'The app could not go back to the version before.\\n' >&2; exit 1; }
  fi
  ACTIVE="$(basename "$(readlink "$ROOT/current" 2>/dev/null || true)")"
  if [ -n "$ACTIVE" ] && [ ! -f "$VERSIONS/$ACTIVE/.complete" ]; then ACTIVE=""; fi
  PREVIOUS=""
  RUNNING=false
  if systemctl --user is-active --quiet "${REMOTE_UNIT}"; then RUNNING=true; fi
  STATE=ready
  SWITCHED=false
  if [ "$ACTIVE" != "$ID" ]; then
    if [ -z "$ACTIVE" ]; then
      use_version "$ID"
      RUNNING=false
    elif active_is_newer; then
      STATE=newer
    elif failed_lately; then
      STATE=failed
    elif [ "$RUNNING" = true ] && is_busy; then
      STATE=busy
    else
      if [ "$RUNNING" = true ]; then service stop; fi
      rm -rf "$SAVED"
      save_data || { rm -rf "$SAVED"; service start; printf 'There is no room for a safety copy.\\n' >&2; exit 1; }
      PREVIOUS="$ACTIVE"
      SWITCHED=true
      RUNNING=false
      echo "$ID $PREVIOUS" >"$TRYING"
      sync
      use_version "$ID"
    fi
  fi

  write_unit
  service enable --quiet
  if [ "$RUNNING" = false ]; then start_again; fi
  STAYS_ON=false
  if [ "$(loginctl show-user "$(id -un)" -p Linger --value 2>/dev/null || true)" = yes ] || loginctl enable-linger >/dev/null 2>&1; then
    STAYS_ON=true
  fi
  if ! wait_for_server; then
    journalctl --user -u "${REMOTE_UNIT}" -n 20 --no-pager >&2 2>/dev/null || true
    if [ "$SWITCHED" = false ] || ! go_back; then
      printf 'The app did not start.\\n' >&2
      exit 1
    fi
  fi
  rm -f "$TRYING"
  if [ "$SWITCHED" = true ] && [ "$STATE" = ready ]; then
    rm -f "$VERSIONS/$ID/.failed"
    for OLD in "$VERSIONS"/*; do
      [ "$OLD" = "$VERSIONS/$ID" ] || [ "$OLD" = "$VERSIONS/$PREVIOUS" ] || rm -rf "$OLD"
    done
  fi
  printf '{"state":"%s","active":"%s","staysOn":%s,"link":%s}\\n' "$STATE" "$ACTIVE" "$STAYS_ON" "$(cat "$LINK")"
}
activate
`;
}
