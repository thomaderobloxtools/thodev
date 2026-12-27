# Thodev OBF — GitHub + Cloudflare Pages

## Deployment model

GitHub is the source repository and Cloudflare Pages is the build and runtime platform. The Pages project is connected to `thomaderobloxtools/thodev`, deploys the `main` branch, and builds the repository root. No Wispbyte, VPS, separate Node host, backend URL, or API secret is required for the website obfuscator.

The public browser downloads only the landing page, editor UI, CSS, JavaScript, and normal static assets. The compiler, VM, bytecode transforms, payload encoder, cipher, and build-key generation remain in the private Pages Functions bundle under `functions/_lib/backend/`. The browser calls only the same-origin `/api/obfuscate` route and receives progress events plus the completed output; it does not receive the compiler source as a static file.

## Cloudflare Pages settings

In Workers & Pages → Pages → the Thodev project → Settings → Builds & deployments:

- Production branch: `main`
- Build command: leave empty
- Build output directory: `.`
- Root directory: `/`

Keep the repository connected to GitHub. Every push to `main` triggers a Pages build and deployment. The `functions/` directory is deployed as Pages Functions; `_routes.json` limits invocation to `/api/*`, so static page and asset requests bypass Functions.

No website-specific environment variables or secrets are required. Do not add a backend URL or expose any compiler key in `index.html` or editor JavaScript.

## Cloudflare runtime requirements

The web API imports the existing Lua/Luau obfuscator directly into a Pages Function. It does not start a Node HTTP server, create a Node worker thread, or run the optional native C++ child process. The bundled WebAssembly accelerator is included with the Function; the obfuscator retains its JavaScript fallback.

Cloudflare Workers Free allows 10 ms CPU time per HTTP request. Workers Paid defaults to 30 seconds and can be configured up to 5 minutes. Pages Function requests count against the Workers plan's CPU limits. The current Thodev compiler took about 208–219 ms to obfuscate the 1.1 KB default regression sample in local Node tests, before accounting for Cloudflare's runtime differences. Therefore the Free CPU limit is not sufficient for reliable obfuscation. The static website can still deploy on Free, but actual obfuscation needs Workers Paid (or a substantially lighter compiler). After upgrading, set the Pages Function CPU limit to at least 30,000 ms in Workers & Pages → the Thodev Pages project → Settings → Functions/CPU limits, then redeploy.

Pages Functions use a single isolate for each active execution and do not support the Node `worker_threads` or native `child_process` execution model. The Pages API processes one obfuscation job at a time per isolate and rejects another concurrent job with HTTP 429. The in-isolate rate limiter is a basic per-isolate safeguard, not a globally shared quota. For a public production service, add a Cloudflare WAF rate-limiting rule or Turnstile before opening the endpoint broadly.

## Routes

- `/` — landing page
- `/editor/` — Lua/Luau editor
- `/api/health` — Pages Function health check
- `/api/obfuscate` — server-side Lua/Luau obfuscation with Server-Sent Events progress

`functions/_lib/` is an internal module directory, not a public asset directory. The compiler and cipher modules must never be copied into `assets/` or referenced by a browser `<script>` tag.

## Discord bot

The existing Discord bot source remains in the repository under `functions/_lib/backend/index.js`. Cloudflare Pages does not run the long-lived Discord Gateway process. The website deployment does not import or start the Discord bot. If the Discord bot is needed, it must run in a separate always-on Node.js process; this is independent of the Pages website and is not required for the web obfuscator API.

## Local checks

Run `npm run check` to validate JavaScript syntax. The Lua regression workflows remain in `.github/workflows/test-lua.yml`. Cloudflare production runtime behavior and execution on third-party Roblox executors must be validated separately; passing a local JavaScript test does not prove compatibility with every executor.


## Pastefy raw links and account quota

The editor can publish an obfuscated output as an unlisted Pastefy paste and return its direct raw URL. Each Discord-authenticated web account can create up to 10 raw links during a rolling 24-hour period. The quota resets automatically 24 hours after the first successful link in that period. There is no welcome refill, bonus refill, bot callback, or account-verification reward for raw links.

The Pages Function reads `KEY_PASTEFY` from the server-side environment only; never add this key to editor JavaScript or public HTML. Discord login identifies the website account; the Discord bot is not required for raw-link quotas.

### Required Cloudflare setup

1. In Cloudflare Dashboard, open **Storage & databases → D1 SQL Database** and create `thodev-paste-quota`.
2. Open that database's **Console** and execute `migrations/0001_paste_link_quota.sql`.
3. Add the database's actual UUID to the `[[d1_databases]]` block in the root `wrangler.toml`, using binding `PASTE_QUOTA_DB`.
4. In the Pages project **Settings → Variables and Secrets**, ensure `KEY_PASTEFY` is configured as a Secret. No `PASTE_QUOTA_GRANT_SECRET`, bot-side variable, or separate bot host is needed for raw-link quotas.
5. After changing Pages variables or Wrangler bindings, trigger a new deployment so the running Pages Functions receive the updated configuration. Pushes to `main` trigger the production deployment.

Pastefy failures do not charge the user's quota. The quota is stored persistently by Discord user ID in D1; concurrent requests cannot exceed the 10-link limit. Existing databases created with the earlier quota schema may still contain unused `bonus_refill_*` columns; the application no longer reads or writes them and they do not grant any extra links.

### 404 routing

A root-level `404.html` is served by Cloudflare Pages for unknown static paths with HTTP 404. It keeps the requested URL (for example, `/abcxyz`) intact and does not append query parameters or redirect. Existing files such as `/editor/`, `/privacy`, and Pages Function routes under `/api/*` remain independently routed.
