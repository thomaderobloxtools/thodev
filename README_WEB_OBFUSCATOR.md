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

The editor can publish an obfuscated output as an unlisted Pastefy paste and return its direct raw URL. The Pages Function reads `KEY_PASTEFY` from the server-side environment only; never add this key to editor JavaScript or public HTML.

### Required Cloudflare setup

This feature uses a D1 database so usage is persistent per Discord user and concurrent requests cannot exceed the limit.

1. In Cloudflare Dashboard → Workers & Pages → D1, create a database named `thodev-paste-quota`.
2. Open the D1 Console for that database and execute `migrations/0001_paste_link_quota.sql`.
3. Copy its real database ID from the D1 overview. This repository's root `wrangler.toml` has `pages_build_output_dir`, so when the Pages project uses this Wrangler file it is the source of truth for bindings. Cloudflare recommends downloading the current Pages config first (`npx wrangler pages download config thodev`) and reviewing it before changing it. Merge this D1 block into the downloaded/current file, replacing the placeholder with the actual UUID:
   ```toml
   [[d1_databases]]
   binding = "PASTE_QUOTA_DB"
   database_name = "thodev-paste-quota"
   database_id = "REPLACE_WITH_THE_REAL_D1_DATABASE_ID"
   ```
   Do not commit the placeholder value. If Preview deployments should also create raw links, create a separate Preview D1 database and configure its ID as `preview_database_id`; do not point test traffic at the production database.
4. In Workers & Pages → Pages → Thodev → Settings → Variables and Secrets, add `KEY_PASTEFY` (the Pastefy API token, if not already configured) and `PASTE_QUOTA_GRANT_SECRET` (a random secret of at least 32 characters). Keep secrets out of `wrangler.toml`.
5. Add the same `PASTE_QUOTA_GRANT_SECRET` to the separate Discord bot host's environment. Keep `TDEV_WEB_BASE_URL=https://thodev.site`. Redeploy Pages after changing its Wrangler bindings and redeploy the bot after changing its environment.

The Discord bot notifies the website when a user accepts the Terms for the first time and receives starter credits. The website stores one one-time 10-link refill for that Discord ID. Repeated login/logout or repeated webhook delivery cannot create another refill. The normal quota is 10 raw links per rolling 24-hour window. Once the current 10 uses are exhausted, an eligible new account's one-time refill starts another 10-use window; that bonus can only be used once.

Pastefy failures do not charge the user's quota. The browser receives only the generated raw URL and quota summary; the Pastefy API key remains on the server.

### 404 routing

A root-level `404.html` is served by Cloudflare Pages for unknown static paths with HTTP 404. It keeps the requested URL (for example, `/abcxyz`) intact and does not append query parameters or redirect. Existing files such as `/editor/`, `/privacy`, and Pages Function routes under `/api/*` remain independently routed.
