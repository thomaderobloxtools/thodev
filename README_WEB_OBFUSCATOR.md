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

Pages Functions use a single isolate for each active execution and do not support the Node `worker_threads` or native `child_process` execution model. The Pages API processes one obfuscation job at a time per isolate and rejects another concurrent job with HTTP 429. Obfuscation requests require a valid Discord session and same-origin request, then pass a backend per-account rate limiter and bounded job queue. The per-isolate limiter is not a globally shared network quota; keep account authorization and any future shared limits in server-side storage.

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

The editor publishes the exact obfuscated output as an unlisted Pastefy raw URL. Each Discord-authenticated account can successfully create up to **20 raw links in a rolling 24-hour window**. Deleting a link does not restore a creation. Separately, the account can retain up to **100 active links in its history**; deleting a link frees only one history slot. These two counters are intentionally independent.

### Required setup

1. Keep the existing D1 binding named \`PASTE_QUOTA_DB\`.
2. Keep \`KEY_PASTEFY\` configured as a server-side Secret in the Pages project's **Settings → Variables and Secrets**.
3. No CAPTCHA, Turnstile site key, Turnstile secret, or manual SQL migration is required. Pages Functions automatically create the \`paste_link_history\` and \`paste_link_usage\` tables and their indexes on first use.

The history table stores the Pastefy ID, raw URL, title, creation time and SHA-256 output fingerprint, but not the script body. The usage table records each successful link creation and is deliberately not cleared when a user deletes one link or uses Delete All Links. The rolling daily count expires naturally as each successful creation becomes older than 24 hours.

The endpoints require the signed-in Discord session and same-origin requests. The backend enforces the daily limit atomically in D1, separately enforces the 100-entry history capacity, checks duplicate output fingerprints, and applies per-account request limits. The Pastefy API key never reaches the browser. Pastefy failures before a link is successfully created do not consume a daily creation.

### 404 routing

A root-level `404.html` is served by Cloudflare Pages for unknown static paths with HTTP 404. It keeps the requested URL (for example, `/abcxyz`) intact and does not append query parameters or redirect. Existing files such as `/editor/`, `/privacy`, and Pages Function routes under `/api/*` remain independently routed.
