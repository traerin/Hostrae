# Users' own domain names

A site always has its address in your domain (`blog.example.com`). Its owner can add domains they own, such as `www.their-domain.org`: the page is the
same and their domain stays in the address bar. They do it alone, from the site's settings → **Domain name**: Hostrae shows the DNS record to create,
checks it, and turns the domain on. You only enable the feature once, in **Administration → Settings → Users' domain names**.

## Which choice is yours?

| Your situation | Choice in Hostrae | What to prepare |
|---|---|---|
| Your domain goes through Cloudflare (orange cloud), Hostrae installed with `install.sh` | Created by Cloudflare | Steps 1 to 3 below |
| Your domain goes through Cloudflare, with your own reverse proxy | Created by Cloudflare | Steps 1 to 4 below |
| Visitors reach your server directly, Hostrae installed with `install.sh` | Created by the reverse proxy | Nothing |
| Visitors reach your own reverse proxy directly | Created by the reverse proxy | [A few lines of Caddy](#without-cloudflare-with-your-own-reverse-proxy) |

With two machines, the agent must be up to date and `bash /opt/hostrae/agent/hostrae-limites enable` must have been run on the machine that runs the
sites. `install.sh` already does it.

## With Cloudflare

Cloudflare creates the certificates (its "Cloudflare for SaaS" service) and your server's address stays hidden. Do this once. In the examples, your domain
is `example.com` and Hostrae is at `app.example.com`.

**1. Enable the service.** At Cloudflare, open your domain → SSL/TLS → Custom Hostnames → enable. A payment method is requested. The first 100 domains are
free, and Hostrae refuses the 101st (`CUSTOM_DOMAINS_MAX` in `.env` changes this). Leave "Fallback Origin" and the list of hostnames empty: Hostrae fills
them in.

**2. Create a DNS record.** Same domain, DNS → Records → Add record:

| Type | Name | Target | Proxy status |
|---|---|---|---|
| `CNAME` | `domains` | `app.example.com` | Proxied (orange cloud) |

**3. Give Hostrae a token.** In your Cloudflare profile → [API Tokens](https://dash.cloudflare.com/profile/api-tokens) → Create Token → custom token, limited
to your domain, with these two permissions:

- Zone → DNS → Read
- Zone → SSL and Certificates → Edit

Copy the token into Hostrae, **Administration → Settings → Cloudflare**, with the zone ID shown on the Overview page of your domain at Cloudflare. If
Hostrae already has a token, edit it and add the second permission instead. Don't "Roll" it: its value would change.

**4. Only with your own reverse proxy**: send every address it doesn't know to the sites. With Caddy, add this block at the end:

```
https:// {
	reverse_proxy http://RUNTIME:8080 {
		header_up X-Forwarded-For {http.request.header.CF-Connecting-IP}
	}
}
```

Cloudflare connects to your proxy under the name `domains.example.com`, so your wildcard certificate is enough, and gives the visitor's domain in the
`Host` header. If your proxy answers `421`, it refuses this difference: in Caddy, it is the `strict_sni_host` option.

**5. Turn it on**: in Hostrae, **Administration → Settings → Users' domain names**, choose **Created by Cloudflare** and save. Hostrae checks steps 1 to 3
and says which one is missing. It can't check step 4: if a domain is active but shows an empty page or an error, look there first.

## Without Cloudflare

The server must be reachable from the Internet on ports 80 and 443. Choose **Created by the reverse proxy** and save. With the reverse proxy provided by
Hostrae (`install.sh`, or `COMPOSE_PROFILES=proxy`), that's all: each certificate is created at the first visit, only for domains that Hostrae has checked.

### Without Cloudflare, with your own reverse proxy

It must create certificates on demand and ask Hostrae first. With Caddy, in the global options at the top of the file:

```
{
	on_demand_tls {
		ask http://CORE:3000/api/proxy/certificate
	}
}
```

and at the end:

```
https:// {
	tls {
		on_demand
	}
	reverse_proxy http://RUNTIME:8080
}
```

Proxies that can't create certificates on demand (nginx, for example) need you to add each domain and its certificate by hand: users are then no longer
autonomous. The simplest is to put Caddy in front.

## What the owner does

- **`www.their-domain.org`**: a `CNAME` record to the address of the site (`blog.example.com`). Nothing else.
- **`their-domain.org`** (no "www"): many sellers refuse a `CNAME` there. The simplest is to use `www`, and the seller's redirection for the bare domain.
  It works directly where the seller offers "CNAME flattening" or "ALIAS"; as the `CNAME` is then invisible, a `TXT` record `_hostrae.their-domain.org`
  containing the address of the site proves the ownership.
- **Domain managed at Cloudflare**: the cloud of the record must be grey ("DNS only"), otherwise the `CNAME` is invisible.
- **Main address**: optional. The other addresses of the site, including the one in your domain, then redirect to it.

The record names the site: nobody can take a domain without controlling its DNS. A domain that stops leading here is reported to its owner, not cut off.
