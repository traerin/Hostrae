# Contributing

Bug reports and ideas are welcome as issues. For a bug, give the version (Administration, or `/health`), what you did, and the matching lines of
`docker compose logs api` or `docker logs hostrae-agent`, without any password or token.

For anything larger than a small fix, open an issue first.

## Before a pull request

```
npm ci
npm run build          type check and compile
npm run langues        every text exists in every language
npm run build:editeur  code editor bundle
```

- **Texts**: never in the code. Add a key to every file in `lang/` and use `tr('zone.short_name', values…)`.
- **Migrations** (`migrations/`): add a new numbered file, never change one that has been released.
- **Security**: user code only ever runs in gVisor, users never choose a path on the server, and an error message never contains a secret.
- Code names and comments are mostly French. English is fine for new ones.

## Adding a language

Copy `lang/en.json` to `lang/<code>.json`, change `_meta` and translate the values. The language appears in the menu at the next start.
