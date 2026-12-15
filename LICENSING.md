# Licensing — Markdown Converter (`markdown-converter`)

This product is licensed through the ConcreteInfo licensing service.
The schema-1 manifest is `licensing.json` at the repository root.

## Architecture

- Stack: electron, pandoc
- Platform: desktop
- License mode: onprem
- Subjects: user, device, domain, subscriber
- SDK source: sdks/javascript

## Call-home

- Call-home: interval_hours=24, grace_hours=72

## Environment

- `LICENSING_SERVER_URL` — licence server URL; default `https://lic.concreteinfo.online`.
- `LICENSING_APP_SLUG` — product slug; emit `markdown-converter`.
- `LICENSING_PUBLIC_KEY` — RSA-256 public key used to verify license JWTs.
- `LICENSING_KEY` — serial key (on-prem runtime, user-entered).
- `LICENSING_API_KEY` — API key (server-side only, never bundled in client code).

## Public integration endpoint

`GET /api/public/apps/markdown-converter/integration`

## Plans

- Starter: seat_limit=1, term_days=365, billing_cycle=annual
- Professional: seat_limit=1, term_days=365, billing_cycle=annual
- Enterprise: seat_limit=unlimited, term_days=365, billing_cycle=annual

## Build instructions

1. Read `licensing.json` at the repo root before building.
2. Refresh the public configuration with:

   ```bash
   curl -fsS "$LICENSING_SERVER_URL/api/public/apps/markdown-converter/integration"
   ```

   Use the response to obtain `public_key`, `call_home`, and `endpoints` (no secret is returned).
3. Emit `LICENSING_APP_SLUG`, `LICENSING_PUBLIC_KEY`, and `LICENSING_SERVER_URL` into the runtime configuration. The server URL defaults to `https://lic.concreteinfo.online`.
4. Choose the runtime authentication path: on-prem runtime uses the user-entered serial key (`LICENSING_KEY`); server-side integrations use `LICENSING_API_KEY`.
5. Never embed the API key (`LICENSING_API_KEY`) or the serial key (`LICENSING_KEY`) in client bundles or public artifacts.
