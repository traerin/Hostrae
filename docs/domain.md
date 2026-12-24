# Changing the domain

Files, databases, accounts and settings are not affected: only the addresses change. In this example, `old.com` becomes `new.com`. Keep `old.com`
registered afterwards: whoever buys it would receive its visitors.

## 1. DNS

Create the same records for the new domain as for the old one: `app.new.com` and `*.new.com`, leading to your reverse proxy (or to the server, on a
single machine). Leave the old ones in place.

## 2. Reverse proxy

**Single machine (`install.sh`)**: nothing to do, certificates are created at the first visit.

**Your own reverse proxy**: copy the two blocks of the old domain for the new one (see [Two machines](two-machines.md#reverse-proxy)), and make sure your
certificate provider has access to the new zone. Both domains work side by side during the change.

## 3. Hostrae

In the `.env` file of Hostrae (`/opt/hostrae/app/.env`), change:

```
SITES_DOMAIN=new.com
HOSTRAE_URL=https://app.new.com
```

then, in the same folder:

```
docker compose up -d
```

Sign in again at `https://app.new.com`.

## 4. The sites

Hostrae notices the change. In Administration, a yellow banner lists the sites to put back online: **Apply to all**. They restart one after the other,
a few seconds each. Stopped sites take their new address the next time they are applied or published.

If you use the Cloudflare check, enter the new zone in Administration > Settings.

## 5. Old addresses

Redirect them, so that no link breaks. With Caddy:

```
app.old.com, *.old.com {
	tls {
		dns YOUR_PROVIDER YOUR_TOKEN
	}
	@site header_regexp host Host ^([a-z0-9-]+)\.old\.com$
	redir @site https://{re.host.1}.new.com{uri} permanent
}
```

## 6. What contains the address

- GitHub webhooks: copy the new address from the site's Repository tab.
- Applications that store their own address, such as WordPress (Settings > General).
- The sender address in Administration > Settings > Email sending, if it belongs to the old domain.
