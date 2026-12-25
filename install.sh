#!/bin/bash
# Installs or updates Hostrae on a single machine. Run as root on a dedicated Debian or Ubuntu server: bash install.sh
# Safe to run again: an existing installation keeps its settings, passwords and data. Details: docs/install.md
set -euo pipefail

HERE=$(cd "$(dirname "$(readlink -f "$0")")" && pwd)
ROOT=/opt/hostrae; APP=$ROOT/app; ENV=$APP/.env; LOG=/var/log/hostrae-install.log
SITES_DOMAIN=''; HOSTRAE_HOST=''; ACME_EMAIL=''; ADMIN_NAME=''; LANGUAGE_CODE=''; LOCAL_CERTS=''; YES=''; NET=10.214.0

usage() {
  cat <<'TXT'
Usage: bash install.sh [options]        (without options, the script asks what it needs)
  --domain example.com        sites are published at <name>.example.com
  --host app.example.com      address of the Hostrae interface (default: app.<domain>)
  --email you@example.com     Let's Encrypt account and first administrator
  --admin-name "Your Name"    name of the first administrator
  --language en|fr            language of the interface before sign-in (default: en)
  --local-certs               test without a public domain: certificates your browser will not trust
  --yes                       never ask (administrator password in HOSTRAE_ADMIN_PASSWORD)
TXT
}
while [ $# -gt 0 ]; do
  case $1 in
    --domain) SITES_DOMAIN=${2:-}; shift 2;; --host) HOSTRAE_HOST=${2:-}; shift 2;; --email) ACME_EMAIL=${2:-}; shift 2;;
    --admin-name) ADMIN_NAME=${2:-}; shift 2;; --language) LANGUAGE_CODE=${2:-}; shift 2;;
    --local-certs) LOCAL_CERTS=yes; shift;; --yes) YES=yes; shift;; -h|--help) usage; exit 0;; *) usage; exit 1;;
  esac
done

if [ -t 1 ]; then B=$'\e[1m'; R=$'\e[31m'; G=$'\e[32m'; Y=$'\e[33m'; N=$'\e[0m'; else B=''; R=''; G=''; Y=''; N=''; fi
step() { printf '\n%s%s%s\n' "$B" "$1" "$N"; }
ok() { printf '  %sOK%s  %s\n' "$G" "$N" "$1"; }
warn() { printf '  %s!%s   %s\n' "$Y" "$N" "$1"; }
die() { printf '\n%sStopped:%s %s\n' "$R" "$N" "$1" >&2; exit 1; }
# Long commands write to the log; its last lines are shown only on failure.
quiet() { "$@" >>"$LOG" 2>&1 || { local c=$?; tail -25 "$LOG" >&2; return $c; }; }
ask() { # ask VARIABLE "question" "default"
  local v=${!1} d=${3:-}
  while [ -z "$v" ]; do
    if [ -n "$YES" ]; then v=$d; [ -n "$v" ] || die "missing option for: $2"; break; fi
    read -rp "  $2${d:+ [$d]}: " v </dev/tty || die "no terminal to ask questions: use the options (bash install.sh --help)"; v=${v:-$d}
  done
  printf -v "$1" '%s' "$v"
}
ask_password() { # ask_password E-MAIL, into PASSWORD
  [ -z "$YES" ] || die "with --yes, give the administrator password in HOSTRAE_ADMIN_PASSWORD"
  local again
  while :; do
    read -rsp "  Password for $1 (12 characters at least, not shown): " PASSWORD </dev/tty || die "no terminal to ask the administrator password: use HOSTRAE_ADMIN_PASSWORD"; echo
    [ ${#PASSWORD} -ge 12 ] || { warn "too short"; continue; }
    read -rsp "  Same password again: " again </dev/tty; echo
    [ "$PASSWORD" = "$again" ] && return; warn "the two passwords are different"
  done
}
confirm() { [ -n "$YES" ] && return 0; local v; read -rp "  $1 [y/N]: " v </dev/tty || return 1; [[ $v =~ ^[yYoO] ]]; }
setting() { sed -n "s/^$1=//p" "$ENV" 2>/dev/null | tail -1; }
compose() { (cd "$APP" && docker compose "$@"); }
DOMAIN_RE='^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$'; EMAIL_RE='^[^@[:space:]"'"'"'$\\]+@[^@[:space:]"'"'"'$\\]+\.[^@[:space:]"'"'"'$\\]+$'

# ---------- 1. This machine ----------
step "1/7  Checking this machine"
[ "$(id -u)" = 0 ] || die "run it as root: sudo bash install.sh"
umask 022; touch "$LOG"; chmod 600 "$LOG"
[ -f "$HERE/compose.single.yaml" ] && [ -f "$HERE/agent/agent.mjs" ] || die "run install.sh from the complete Hostrae folder"
. /etc/os-release
case "$ID" in debian|ubuntu) ;; *) die "Debian or Ubuntu is required (this machine: ${PRETTY_NAME:-$ID})";; esac
ARCH=$(dpkg --print-architecture); case $ARCH in amd64|arm64) ;; *) die "unsupported processor: $ARCH";; esac
[ -d /run/systemd/system ] || die "systemd is required"
[ -f /sys/fs/cgroup/cgroup.controllers ] || die "cgroup v2 is required (Debian 12 or Ubuntu 22.04, or newer)"
if systemd-detect-virt --container --quiet; then die "this is a container (LXC, OpenVZ…): Hostrae needs a real or virtual machine"; fi
# KEEP: settings already written. UPDATE: the installation was completed once (otherwise, a first run was interrupted: carry on).
KEEP=''; UPDATE=''; if [ -f "$ENV" ]; then
  [[ "$(setting COMPOSE_FILE)" == *compose.single.yaml* ]] || die "$ENV exists and is not a single-machine installation: nothing was changed"
  KEEP=yes; [ -f "$ROOT/.installed" ] && UPDATE=yes
fi
RAM=$(awk '/MemTotal/{print int($2/1024)}' /proc/meminfo); DISK=$(df -Pm /opt | awk 'NR==2{print $4}')
if [ -z "$KEEP" ]; then
  [ "$RAM" -ge 1800 ] || die "2 GB of memory at least (4 GB advised): $RAM MB found"
  [ "$DISK" -ge 12000 ] || die "12 GB of free disk space at least: $DISK MB found"
  [ "$RAM" -ge 3600 ] || warn "$RAM MB of memory: 4 GB is advised to host several sites"
  if [ -n "$(ss -Hltn '( sport = :80 or sport = :443 )')" ]; then ss -Hltnp '( sport = :80 or sport = :443 )'; die "ports 80 and 443 must be free"; fi
  if [[ "$(ip -4 route)" == *"$NET."* ]]; then NET=10.215.7; fi
  if command -v docker >/dev/null && [ -n "$(docker ps -q 2>/dev/null)" ]; then
    warn "other containers run here. The Hostrae firewall will keep them from reaching your private network and this machine."
    confirm "Continue anyway? A dedicated machine is advised" || die "nothing was changed"
  fi
fi
ok "${PRETTY_NAME:-$ID}, $ARCH, $RAM MB of memory, $((DISK / 1024)) GB free"

# ---------- 2. Settings ----------
if [ -n "$KEEP" ]; then
  step "2/7  Settings"; SITES_DOMAIN=$(setting SITES_DOMAIN); HOSTRAE_URL=$(setting HOSTRAE_URL); HOSTRAE_HOST=${HOSTRAE_URL#https://}
  NET=$(setting SINGLE_NET); [ -n "$(setting CADDY_GLOBAL)" ] && LOCAL_CERTS=yes
  if [ -n "$UPDATE" ]; then ok "update of $HOSTRAE_HOST: $(cat "$APP/VERSION") -> $(cat "$HERE/VERSION")"; else ok "carrying on with the installation of $HOSTRAE_HOST"; fi
else
  step "2/7  Settings"
  ask SITES_DOMAIN "Domain of the sites (example.com gives <name>.example.com)"; SITES_DOMAIN=${SITES_DOMAIN,,}
  [[ $SITES_DOMAIN =~ $DOMAIN_RE ]] || die "\"$SITES_DOMAIN\" is not a domain name such as example.com"
  ask HOSTRAE_HOST "Address of the Hostrae interface" "app.$SITES_DOMAIN"; HOSTRAE_HOST=${HOSTRAE_HOST,,}
  [[ $HOSTRAE_HOST =~ $DOMAIN_RE ]] && [ "$HOSTRAE_HOST" != "$SITES_DOMAIN" ] || die "\"$HOSTRAE_HOST\" must be a complete name, different from $SITES_DOMAIN"
  ask ACME_EMAIL "Your e-mail (administrator account, and notices about certificates)"; ACME_EMAIL=${ACME_EMAIL,,}
  [[ $ACME_EMAIL =~ $EMAIL_RE ]] || die "\"$ACME_EMAIL\" is not an e-mail address"
  ask ADMIN_NAME "Your name" "Administrator"
  ask LANGUAGE_CODE "Language, en or fr" "en"; [ -f "$HERE/lang/$LANGUAGE_CODE.json" ] || die "unknown language: $LANGUAGE_CODE"
  PASSWORD=${HOSTRAE_ADMIN_PASSWORD:-}; unset HOSTRAE_ADMIN_PASSWORD
  [ -n "$PASSWORD" ] || ask_password "$ACME_EMAIL"
  [ ${#PASSWORD} -ge 12 ] || die "the administrator password needs 12 characters at least"
  HOSTRAE_URL=https://$HOSTRAE_HOST
  # DNS: both names must lead here, otherwise no certificate can be created.
  if [ -z "$LOCAL_CERTS" ]; then
    A=$(getent ahosts "$HOSTRAE_HOST" | awk '{print $1}' | sort -u | tr '\n' ' ' || true)
    W=$(getent ahosts "check-$RANDOM.$SITES_DOMAIN" | awk '{print $1}' | sort -u | tr '\n' ' ' || true)
    MISSING=''; [ -n "$A" ] || MISSING="$HOSTRAE_HOST"; [ -n "$W" ] || MISSING="$MISSING *.$SITES_DOMAIN"
    if [ -n "$MISSING" ]; then
      warn "no DNS record yet for: $MISSING"; warn "create an A record (and AAAA if this server has IPv6) to this server's public address"
      confirm "Continue? HTTPS will start working once the records exist" || die "nothing was changed"
    else ok "$HOSTRAE_HOST leads to $A"; ok "*.$SITES_DOMAIN leads to $W"; echo "      Both must be the public address of this server."; fi
  fi
fi

# ---------- 3. Docker ----------
step "3/7  Docker"
export DEBIAN_FRONTEND=noninteractive
install_packages() { quiet apt-get install -y -o DPkg::Lock::Timeout=300 "$@"; }
if ! command -v curl >/dev/null || ! command -v nft >/dev/null || ! command -v openssl >/dev/null || ! command -v gpg >/dev/null || [ ! -d /etc/ssl/certs ]; then
  quiet apt-get update -o DPkg::Lock::Timeout=300 || die "apt-get update failed"
  install_packages ca-certificates curl gnupg nftables openssl iproute2 || die "installing the base tools failed"
fi
if ! command -v docker >/dev/null; then
  echo "  Installing Docker from download.docker.com…"
  install -m 755 -d /etc/apt/keyrings
  curl -fsSL "https://download.docker.com/linux/$ID/gpg" -o /etc/apt/keyrings/docker.asc || die "download.docker.com can't be reached"
  echo "deb [arch=$ARCH signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/$ID $VERSION_CODENAME stable" > /etc/apt/sources.list.d/docker.list
  quiet apt-get update -o DPkg::Lock::Timeout=300 && install_packages docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin || die "installing Docker failed"
fi
quiet systemctl enable --now docker || die "Docker doesn't start"
DV=$(docker version --format '{{.Server.Version}}' 2>/dev/null || echo 0); CV=$(docker compose version --short 2>/dev/null || echo 0); CV=${CV#v}
[ "${DV%%.*}" -ge 25 ] 2>/dev/null || die "Docker 25 or newer is required (found: $DV). Remove the distribution's docker packages, then run this script again"
printf '2.24.0\n%s\n' "$CV" | sort -VC || die "Docker Compose 2.24 or newer is required (found: $CV)"
[ "$(docker info --format '{{.CgroupDriver}}')" = systemd ] || die "Docker must use the systemd cgroup driver (native.cgroupdriver=systemd in /etc/docker/daemon.json)"
ok "Docker $DV, Compose $CV"

# ---------- 4. gVisor ----------
step "4/7  gVisor (isolates every site from this machine)"
if ! command -v runsc >/dev/null; then
  echo "  Installing gVisor from gvisor.dev…"
  curl -fsSL https://gvisor.dev/archive.key | gpg --dearmor --yes -o /etc/apt/keyrings/gvisor.gpg || die "gvisor.dev can't be reached"
  chmod 644 /etc/apt/keyrings/gvisor.gpg
  echo "deb [arch=$ARCH signed-by=/etc/apt/keyrings/gvisor.gpg] https://storage.googleapis.com/gvisor/releases release main" > /etc/apt/sources.list.d/gvisor.list
  quiet apt-get update -o DPkg::Lock::Timeout=300 && install_packages runsc || die "installing gVisor failed"
fi
if [[ "$(docker info --format '{{json .Runtimes}}')" != *'"runsc"'* ]]; then
  quiet runsc install || die "gVisor could not be added to Docker"
  quiet systemctl restart docker || die "Docker doesn't restart with gVisor: see /etc/docker/daemon.json"
fi
quiet docker pull caddy:2-alpine || die "Docker Hub can't be reached"
# Hostrae never runs a site outside gVisor: without it, there is nothing to install.
# Proof: an ordinary container shares this machine's kernel, a gVisor one brings its own.
KERNEL=$(docker run --rm --runtime=runsc --network none --entrypoint cat caddy:2-alpine /proc/version 2>>"$LOG" || true)
if [ -z "$KERNEL" ] || [ "$KERNEL" = "$(cat /proc/version)" ]; then
  tail -5 "$LOG" >&2; echo "  kernel seen by the container: ${KERNEL:-none}" >&2
  die "gVisor doesn't work on this machine. Hostrae never runs a site without it"
fi
ok "gVisor works ($(runsc --version | head -1))"

# Virtual machines often hide what the processor can do: recent programs (sharp, Bun, MongoDB...) then refuse to start.
if [ "$(uname -m)" = x86_64 ]; then
  for F in pni ssse3 sse4_1 sse4_2 popcnt; do
    grep -qw -m1 "$F" /proc/cpuinfo || { warn "this processor doesn't show the x86-64-v2 instructions: some sites won't start (sharp, for example)"; warn "in a virtual machine, choose the CPU type x86-64-v2-AES (Proxmox: qm set VMID --cpu x86-64-v2-AES, then stop and start it)"; break; }
  done
fi

# ---------- 5. Files ----------
step "5/7  Files and passwords"
# Everything that runs as root or holds a secret stays readable by root only.
install -d -m 755 "$ROOT" "$ROOT/sites" "$ROOT/traefik"; install -d -m 700 "$ROOT/traefik-journal" "$ROOT/backups"
install -d -m 750 "$ROOT/data"; install -d "$ROOT/data/mariadb" "$ROOT/data/caddy"
install -d -o 1000 -g 1000 -m 700 "$ROOT/data/archives" "$ROOT/data/fichiers"
[ -f "$ROOT/traefik/limites.yml" ] || echo '{}' > "$ROOT/traefik/limites.yml"
DUMP=''
if [ -n "$UPDATE" ]; then
  DUMP=$ROOT/backups/before-$(cut -d' ' -f1 "$HERE/VERSION")-$(date +%Y%m%d-%H%M%S).sql.gz
  (umask 077; compose exec -T db sh -c 'exec mariadb-dump -uroot -p"$MARIADB_ROOT_PASSWORD" --single-transaction --databases "$MARIADB_DATABASE" --add-drop-database' 2>>"$LOG" | gzip > "$DUMP") && [ "$(gzip -dc "$DUMP" | tail -1 | grep -c 'Dump completed')" = 1 ] || { rm -f "$DUMP"; die "the database could not be saved: nothing was changed. Is Hostrae running? (cd $APP && docker compose up -d)"; }
  ok "database saved: $DUMP"
  find "$ROOT/backups" -name "before-*.sql.gz" -printf "%T@ %p\n" | sort -rn | tail -n +6 | cut -d" " -f2- | xargs -r rm -f # the last five are enough
fi
if [ "$HERE" != "$APP" ]; then
  rm -rf "$ROOT/app.new"; mkdir "$ROOT/app.new"
  tar -C "$HERE" --exclude=./node_modules --exclude=./dist --exclude=./.git --exclude=./.env -cf - . | tar -C "$ROOT/app.new" --no-same-owner -xf -
  if [ -n "$UPDATE" ]; then rm -rf "$ROOT/app.previous"; cp -p "$ENV" "$ROOT/app.new/.env"; mv "$APP" "$ROOT/app.previous"; else
    if [ -n "$KEEP" ]; then cp -p "$ENV" "$ROOT/app.new/.env"; fi; rm -rf "$APP"; fi
  mv "$ROOT/app.new" "$APP"
fi
if [ -z "$KEEP" ]; then
  TOKEN=$(openssl rand -hex 32); umask 077
  cat > "$ENV" <<TXT
# Hostrae on a single machine, written by install.sh. Every setting is described in .env.example. Never publish this file.
COMPOSE_PROJECT_NAME=hostrae
COMPOSE_FILE=compose.yaml:compose.single.yaml
SITES_DOMAIN=$SITES_DOMAIN
HOSTRAE_URL=$HOSTRAE_URL
ACME_EMAIL=$ACME_EMAIL
DEFAULT_LANGUAGE=$LANGUAGE_CODE
TIMEZONE=$(timedatectl show -p Timezone --value 2>/dev/null | grep . || echo UTC)
SINGLE_NET=$NET
TRUSTED_PROXIES=$NET.1
CADDY_GLOBAL=${LOCAL_CERTS:+local_certs}
AGENT_TOKEN=$TOKEN
MARIADB_DATABASE=hostrae
MARIADB_USER=hostrae
MARIADB_PASSWORD=$(openssl rand -hex 24)
MARIADB_ROOT_PASSWORD=$(openssl rand -hex 24)
TXT
  cat > "$ROOT/agent.env" <<TXT
# Hostrae agent, written by install.sh. Every setting is described in app/agent/agent.env.example.
AGENT_TOKEN=$TOKEN
BUILD_DOCKERFILES=yes
TXT
  umask 022; unset TOKEN
fi
chmod 600 "$ENV" "$ROOT/agent.env"
ok "$APP"

# ---------- 6. Firewall ----------
step "6/7  Firewall between the sites and this machine"
quiet bash "$APP/agent/hostrae-parefeu" enable single-machine || die "the firewall could not be installed"
ok "a site can reach the Internet, not this machine nor your private network"
if command -v ufw >/dev/null && [[ "$(ufw status)" == "Status: active"* ]]; then quiet ufw allow 80/tcp && quiet ufw allow 443; ok "ufw: ports 80 and 443 open"; fi

# ---------- 7. Start ----------
step "7/7  Starting Hostrae (a few minutes the first time)"
healthy() { # up to 3 minutes; gives up at once if Core keeps crashing
  local id
  for _ in $(seq 90); do
    curl --noproxy '*' -fsS -m 3 "http://$NET.2:3000/health" >/dev/null 2>&1 && return 0
    id=$(compose ps -aq api 2>/dev/null); [ "$(docker inspect -f '{{.RestartCount}}' "${id:-none}" 2>/dev/null || echo 0)" -lt 4 ] || return 1
    sleep 2
  done
  return 1
}
start() { quiet compose pull --ignore-buildable && quiet compose build --pull && quiet compose up -d --remove-orphans && quiet compose up -d --no-deps --force-recreate web && healthy; } # web: Caddy keeps the old file otherwise
if ! start; then
  compose logs --no-log-prefix --tail 30 api 2>/dev/null | cut -c1-400 | tail -6 >&2 || true
  if [ -n "$UPDATE" ] && [ -d "$ROOT/app.previous" ] && [ "$HERE" != "$APP" ]; then
    warn "the new version doesn't start: going back to the previous one"
    compose stop api agent >>"$LOG" 2>&1 || true
    rm -rf "$ROOT/app.failed"; mv "$APP" "$ROOT/app.failed"; mv "$ROOT/app.previous" "$APP"
    quiet compose up -d db && sleep 5
    gzip -dc "$DUMP" | compose exec -T db sh -c 'exec mariadb -uroot -p"$MARIADB_ROOT_PASSWORD"' >>"$LOG" 2>&1 || warn "the database could not be put back: it is in $DUMP"
    quiet bash "$APP/agent/hostrae-parefeu" enable single-machine || true
    quiet compose build && quiet compose up -d --remove-orphans && healthy && die "the previous version is back online. Details: $LOG"
  fi
  die "Hostrae doesn't start. Details: $LOG"
fi
ok "Hostrae $(cut -d' ' -f1 "$APP/VERSION") answers"
if ! compose exec -T api node dist/cli.js has-super-admin >>"$LOG" 2>&1; then
  PASSWORD=${PASSWORD:-${HOSTRAE_ADMIN_PASSWORD:-}}; ADMIN_NAME=${ADMIN_NAME:-Administrator}
  [ -n "$PASSWORD" ] || ask_password "$(setting ACME_EMAIL)" # first run interrupted before this step
  printf '%s' "$PASSWORD" | compose exec -T api node dist/cli.js create-super-admin "$(setting ACME_EMAIL)" "$ADMIN_NAME" || die "the administrator account could not be created: run this script again"
fi; unset PASSWORD HOSTRAE_ADMIN_PASSWORD
AGENT=''; for _ in $(seq 1 30); do [ "$(docker inspect -f '{{.State.Running}} {{.RestartCount}}' hostrae-agent 2>/dev/null)" = "true 0" ] && [ -n "$(docker logs --tail 1 hostrae-agent 2>&1)" ] && { AGENT=yes; break; }; sleep 1; done
if [ -n "$AGENT" ]; then ok "the agent is connected"; else warn "the agent doesn't answer yet: docker logs hostrae-agent"; fi
HTTPS=''; for _ in $(seq 1 30); do curl ${LOCAL_CERTS:+-k} --noproxy '*' -fsS -m 5 --resolve "$HOSTRAE_HOST:443:127.0.0.1" -o /dev/null "$HOSTRAE_URL/" 2>/dev/null && { HTTPS=yes; break; }; sleep 2; done
if [ -n "$HTTPS" ]; then ok "HTTPS works"; else warn "no certificate yet for $HOSTRAE_HOST: check the DNS records and ports 80 and 443, then: docker logs hostrae-web"; fi

touch "$ROOT/.installed"; docker image prune -f >>"$LOG" 2>&1 || true

printf '\n%sHostrae is ready: %s%s\n' "$B" "$HOSTRAE_URL" "$N"
[ -n "$UPDATE" ] || cat <<TXT
Sign in with $(setting ACME_EMAIL).

Keep a copy of these files somewhere else than on this server:
  $ENV
  $ROOT/data/fichiers/.cles/secrets.cle     (without it, the sites' variables and passwords can't be read)

To update later: get the new version, then run its install.sh again.
TXT
