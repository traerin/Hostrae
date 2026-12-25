# Two machines

One machine for Hostrae ("Core": interface, API, database), one for the sites ("Runtime"), and your own reverse proxy. An escape from a site would still
be stopped by the network between them. This takes more work than [the single-machine script](install.md), and expects you to know Docker, DNS and firewalls.

## Firewall

| From | To | Allowed |
| --- | --- | --- |
| Reverse proxy | Core | 3000 |
| Reverse proxy | Runtime | 8080 |
| Runtime | Core | 3000 |
| Runtime | Internet | yes |
| Runtime | Core (other ports), your private network | **no** |

Nothing else needs to reach Core or Runtime, apart from your own SSH access.

## Core

Install Docker, clone Hostrae, then:

```
cp .env.example .env
```

Fill in `.env`: the domain, the address, `CORE_LISTEN` (Core's private address, for example `10.0.0.20:3000`), `TRUSTED_PROXIES` (your reverse proxy's
address), the token and the two passwords (`openssl rand -hex 32`). Then:

```
install -d -o 1000 -g 1000 -m 700 /opt/hostrae/data/archives /opt/hostrae/data/fichiers
docker compose up -d --build
printf '%s' 'YOUR PASSWORD' | docker compose exec -T api node dist/cli.js create-super-admin you@example.com "Your name"
```

## Runtime

Install Docker and [gVisor](https://gvisor.dev/docs/user_guide/install/). `docker run --rm --runtime=runsc hello-world` must work.
In a virtual machine, choose a CPU type that offers x86-64-v2 or newer (Proxmox: `x86-64-v2-AES`), otherwise programs such as `sharp` refuse to start.

**Traefik**, in `/opt/hostrae/runtime/compose.yaml`. Replace `10.0.0.10` (Runtime) and `10.0.0.30` (your reverse proxy):

```yaml
services:
  traefik:
    image: traefik:v3.6
    container_name: traefik
    restart: unless-stopped
    ports: ["10.0.0.10:8080:80"]
    command:
      - --providers.docker=true
      - --providers.docker.endpoint=tcp://docker-api:2375
      - --providers.docker.exposedByDefault=false
      - --entrypoints.web.address=:80
      - --entrypoints.web.forwardedHeaders.trustedIPs=10.0.0.30/32
      - --log.level=INFO
    networks: [default, docker-api]
  docker-api:
    image: tecnativa/docker-socket-proxy:v0.4.1
    restart: unless-stopped
    environment: { CONTAINERS: 1, NETWORKS: 1, POST: 0 }
    volumes: ["/var/run/docker.sock:/var/run/docker.sock:ro"]
    networks: [docker-api]
networks:
  docker-api: { internal: true }
```

```
cd /opt/hostrae/runtime && docker compose up -d
```

**The agent.** Create `/opt/hostrae/agent.env` from `agent/agent.env.example` (`CORE_URL`, and the same `AGENT_TOKEN` as Core), readable by root only. Copy
`agent/hostrae-agent-maj` to `/usr/local/sbin/`, make it executable, and run it: it downloads the agent from Core and starts it.

```
hostrae-agent-maj
bash /opt/hostrae/agent/hostrae-parefeu enable
bash /opt/hostrae/agent/hostrae-limites enable
```

The last two set up the firewall between the sites and Runtime, then the visitor limit and the visit counter.

Previews need one more thing: Traefik asks Core who may see them. From Runtime, `docker exec <traefik container> wget -S -O- http://CORE:3000/api/preview/check`
must answer 403 (refused, since there is no key), not a timeout.

To update: Core first (`git pull && docker compose up -d --build`), then `cd && hostrae-agent-maj` on Runtime.

## Reverse proxy

Two things matter: `/api/agent/*` must not be public, and `X-Forwarded-For` must hold the visitor's real address and nothing else. With Caddy:

```
app.example.com {
	@private path /api/agent/* /api/proxy/*
	respond @private 404
	reverse_proxy http://CORE:3000
}
*.example.com {
	tls {
		dns YOUR_PROVIDER YOUR_TOKEN
	}
	reverse_proxy http://RUNTIME:8080
}
```

Behind Cloudflare, add this line to both `reverse_proxy` blocks, and let only Cloudflare reach your proxy (firewall):

```
header_up X-Forwarded-For {http.request.header.CF-Connecting-IP}
```

No reverse proxy yet? Hostrae can start one on Core, with automatic certificates: uncomment `COMPOSE_PROFILES=proxy` and the lines below it in `.env`.
Let's Encrypt limits the number of new certificates per domain and per week: for many sites, prefer a wildcard certificate.
