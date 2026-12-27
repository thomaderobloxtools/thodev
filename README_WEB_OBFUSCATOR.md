# Thodev OBF — GitHub + Cloudflare Pages

## Deployment model

GitHub is the source repository and Cloudflare Pages is the build and runtime platform. The Pages project is connected to `thomaderobloxtools/thodev`, deploys the `main` branch, and builds the repository root. No Wispbyte, VPS, separate Node host, backend URL, or API secret is required for the website obfuscator.

The public browser downloads only the landing page, editor UI, CSS, JavaScript, and normal static assets. The compiler, VM, bytecode transforms, payload encoder, cipher, and build-key generation remain in the private Pages Functions bundle under `functions/_lib/backend/`. The browser calls only the same-origin `/api/obfuscate` route and receives progress events plus the completed output; it does not receive the compiler source as a static file.

## Lua source-protection boundary

The generated Lua must execute in the user's own runtime, so its runtime data and decoding operations can ultimately be inspected by a determined analyst. Per-build VM layout changes and indirect dispatch make fixed-format extractors less reliable; they are a deterrence layer, not a guarantee that client-side code can never be recovered.

Do not place API keys, payment decisions, account credentials, authorization secrets, or other high-value server rules inside a Lua script that is distributed to users. Keep those checks behind a server-controlled API and validate requests server-side. Obfuscation must not be treated as encryption for secrets.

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


## Pastefy raw links, history and account quota

The editor publishes the exact obfuscated output as an unlisted Pastefy raw URL. Each Discord-authenticated web account can create up to 10 raw links per rolling 24-hour period. The editor stores each successful link in D1 together with its title, creation time and SHA-256 output fingerprint; it does not store the script body in the history table.

### Required Cloudflare setup

1. Keep the existing D1 database binding named `PASTE_QUOTA_DB`. It was already used for the 10-link quota table.
2. No D1 Console SQL command is needed for this update. On first use of duplicate detection, history, or raw-link creation, the Pages Function automatically creates `paste_link_history` and its indexes with idempotent `CREATE ... IF NOT EXISTS` statements. The initialization runs once per active Pages isolate and can safely retry after transient D1 errors.
3. Ensure `KEY_PASTEFY` is configured as a server-side Secret in the Pages project's **Settings → Variables and Secrets**.
4. Ensure the existing `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` are set. Raw-link creation uses a dedicated Turnstile action, `thodev_raw_link`, and sends each token to Cloudflare Siteverify. The raw-link token is not the 2-hour obfuscation verification cookie and is checked again for every creation.
5. Future GitHub-connected deployments do not require a manual SQL rerun for this history table. Only a new schema feature that explicitly adds new tables/columns will need its own migration or automatic initializer.

The history and duplicate-check APIs are authenticated with the current Discord web session and only return the signed-in user's records. Duplicate detection compares a SHA-256 fingerprint of the current output. If the same output was published before, the user is shown the previous raw URL and can cancel or choose to create another; a new Turnstile check is required before the new paste is sent to Pastefy.

The quota endpoint only returns the limit, remaining count and reset timestamp required by the UI. Browser requests and their responses remain visible in DevTools by design; hiding them is not a security boundary. Authorization, Turnstile validation, duplicate checks, Pastefy API credentials, history writes and atomic quota enforcement are handled by Pages Functions and D1. The Pastefy API key is never sent to the browser.

Pastefy or database failures do not intentionally charge a quota use. Each account's successful links are limited to 10 in its rolling 24-hour window.

### 404 routing

A root-level `404.html` is served by Cloudflare Pages for unknown static paths with HTTP 404. It keeps the requested URL (for example, `/abcxyz`) intact and does not append query parameters or redirect. Existing files such as `/editor/`, `/privacy`, and Pages Function routes under `/api/*` remain independently routed.
