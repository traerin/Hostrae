# Installing Hostrae on a single machine

One server, one command. Everything runs on it: the interface, the database, the sites, and the reverse proxy with automatic HTTPS.

## What you need

- A **dedicated** server or virtual machine, with nothing else on it: Debian 12 or newer, Ubuntu 22.04 or newer, x86-64 or ARM64.
  Not an LXC or OpenVZ container: gVisor needs a real or virtual machine.
- In a virtual machine, a CPU type that offers x86-64-v2 or newer (Proxmox: `x86-64-v2-AES` or `host`). With an older type, programs such as `sharp`
  refuse to start.
- 2 GB of memory (4 GB advised), 2 processor cores, 20 GB of disk (more for your sites).
- Ports **80 and 443** open to the Internet, and used by nothing else.
- A domain name with two DNS records leading to the server's public address:

| Name | Type | Value |
| --- | --- | --- |
| `app.example.com` | A | the server's IPv4 address |
| `*.example.com` | A | the server's IPv4 address |

Add the same two as AAAA if the server has a public IPv6 address. With Cloudflare, start with the cloud icon grey ("DNS only").

## Install

On the server, as root:

```
apt update && apt install -y git
git clone https://github.com/traerin/hostrae.git
bash hostrae/install.sh
```

The script checks the machine, asks for the domain, your e-mail, your name and a password, then installs Docker, gVisor and Hostrae. It changes
nothing before these checks. If it is interrupted, run it again: it carries on. `bash install.sh --help` lists the options, to install without questions.

To try Hostrae without a public domain, for example on a virtual machine at home, add `--local-certs`: your browser will show a warning about the
certificate. The two names must then lead to the machine through your own DNS or the `hosts` file of your computer.

## Update

In the folder you cloned (not in `/opt/hostrae`):

```
cd hostrae && git pull
bash install.sh
```

Settings, passwords and data are kept. The database is saved first in
`/opt/hostrae/backups`; if the new version doesn't start, the previous one and its database are put back. Hosted sites stay online.

## Back up

Two files, once, somewhere else than on the server:

- `/opt/hostrae/app/.env`: settings and passwords.
- `/opt/hostrae/data/fichiers/.cles/secrets.cle`: without it, the sites' variables and database passwords can't be read.

And regularly, a copy of the whole server (snapshot from your provider or hypervisor) or of `/opt/hostrae` and `/var/lib/docker/volumes`, with Hostrae stopped.

## Behind Cloudflare or another proxy

Hostrae must know which addresses to trust to give the visitor's address. In `/opt/hostrae/app/.env`, set `UPSTREAM_PROXIES` to the ranges published on
https://www.cloudflare.com/ips (separated by spaces), then `cd /opt/hostrae/app && docker compose up -d`. Let only these ranges reach ports 80 and 443.

## Settings

Most settings are in Hostrae itself: Administration > Settings, with the first administrator's account. The domain and the address of Hostrae are in
`/opt/hostrae/app/.env`: see [Changing the domain](domain.md) to change them.

## Useful commands

```
cd /opt/hostrae/app
docker compose ps                    state of every component
docker compose logs --tail 50 api    interface and API
docker logs --tail 50 hostrae-agent  publishing the sites
docker logs --tail 50 hostrae-web    HTTPS and certificates
printf '%s' 'NEW PASSWORD' | docker compose exec -T api node dist/cli.js reset-password you@example.com
```

## How the sites are isolated

- Every site runs in **gVisor**, which stands between it and the machine's kernel. There is no fallback: the installation stops if gVisor doesn't work.
- A firewall (`/etc/hostrae-parefeu.nft`) keeps the sites from reaching this machine, Hostrae itself, your private network and your provider's internal
  addresses, and from sending e-mail directly (port 25). They can reach the Internet.
- Traefik, which receives the visitors, can only read the list of containers. Only the agent gives orders to Docker, and nothing can connect to it.

A single machine is simpler, not stronger: an escape from gVisor would reach Hostrae and its data. To host people you don't trust, prefer **two machines**
separated by a firewall, one for Hostrae (`compose.yaml`) and one for the sites (`agent/`): see [Two machines](two-machines.md).

## Remove

```
docker ps -aq --filter label=hostrae.site | xargs -r docker rm -f
cd /opt/hostrae/app && docker compose down
bash agent/hostrae-parefeu disable
```

The data stays in `/opt/hostrae` and in Docker volumes until you delete them.
