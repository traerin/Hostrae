# Hostrae

Your own small web host. People you invite get a space, create sites from the browser and put them online at `name.your-domain.com`, without touching
the server. You keep control of the machine.

![My sites: one card per site, with its switch and its visits](docs/images/sites-light.png)

## What it does

- **Sites from anything**: files uploaded in the browser, a GitHub repository, a Docker image, a Dockerfile or a `compose.yaml`. PHP and Node.js are detected
  and built for you.
- **Draft, then publish**: nothing changes online until you click Publish. Every version is kept, and any of them can go back online.
- **Own domain names**: each owner puts `www.their-domain.org` on their site by themselves; Hostrae checks the DNS and the certificate follows.
- **Preview**: open your unpublished changes at a private, temporary address, with a copy of the database, before you publish.
- **File explorer and code editor** in the browser, with syntax highlighting.
- **MariaDB databases**, environment variables stored encrypted, persistent folders and volumes, with export and import.
- **Nightly backups** of each site, restored in one click.
- **Spaces with limits**: memory, processor, disk and number of sites per person. Collaborators can be added site by site.
- **Monitoring**: activity graphs, e-mail alerts, request limit per visitor, visit counter without cookies or stored addresses.
- **English and French**, light and dark, computer and phone. A new language is one JSON file.

| | |
| --- | --- |
| ![A site: visits, files, unpublished changes](docs/images/site.png) | ![Dark mode](docs/images/sites-dark.png) |

<img src="docs/images/phone.png" width="280" alt="Hostrae on a phone">

## Install

A dedicated Debian or Ubuntu server, 2 GB of memory (4 GB advised), ports 80 and 443, and a domain with two DNS records (`app` and `*`):

```
apt update && apt install -y git
git clone https://github.com/traerin/hostrae.git
bash hostrae/install.sh
```

The script installs Docker, gVisor and Hostrae, with automatic HTTPS. Requirements, updates, backups: **[docs/install.md](docs/install.md)**.

## Security

Hosting other people's code is risky, so isolation is the heart of the project:

- every site, build and database runs in [gVisor](https://gvisor.dev), with no fallback: without it, Hostrae doesn't run sites;
- sites can't reach the server, Hostrae itself, other people's sites or your private network;
- users never get access to Docker, and compose files are checked and rewritten before use;
- publishing the code of [an isolation test](tests/epreuve-isolation.js) as a site lets you check all this on your own server.

No isolation is perfect. Hostrae is **invitation-only** and made for people you know, not for anonymous sign-ups. If the sites and Hostrae should be better
separated, use [two machines](docs/two-machines.md). To report a vulnerability: [SECURITY.md](SECURITY.md).

## How it works

```
visitor ── HTTPS ──> Caddy ──> Traefik ──> site (gVisor)
                       │
you ───────────────────┴──> Core: interface, API, MariaDB
                              ▲
                              │ asks for tasks
                            Agent ──> Docker
```

**Core** (`src/`, `web/`) keeps accounts, files and versions; it never commands Docker. **The agent** (`agent/`) asks Core for tasks, publishes the sites and
reports their state. It is the only component that talks to Docker, and nothing can connect to it.

The project started in French: the interface and documentation are in English, but names and comments in the code are mostly French, and so are the
[design notes](docs/notes-fr.md).

## Documentation

- [Install, update and back up](docs/install.md)
- [Two machines, or your own reverse proxy](docs/two-machines.md)
- [Changing the domain](docs/domain.md)
- [Users' own domain names](docs/custom-domains.md)
- [Contributing](CONTRIBUTING.md)

## Licence

[AGPL-3.0](LICENSE). You can use, study, change and share Hostrae. If you let people use a modified version over a network, you must offer them its source
code: set `SOURCE_URL` in `.env` to your own repository. The Schibsted Grotesk font is under the [SIL Open Font License](web/polices/LICENCE.txt).
