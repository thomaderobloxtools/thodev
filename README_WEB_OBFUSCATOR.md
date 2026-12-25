# Thodev OBF web deployment

The public Pages site contains only the landing page, editor assets, and two small API gateway functions. The Lua/Luau compiler, VM, worker, cipher code, and Discord bot are stored under `functions/_lib/backend/`. Cloudflare Pages does not publish the `functions/` source directory as static assets; the backend is run separately on the Node.js host.

## 1. Deploy the private Node backend on Wispbyte

Use Node.js 22 or newer and set the server startup command to `npm start` from the repository root. The command builds the optional native payload encoder when a C++20 compiler is available, then starts the web API. If `DISCORD_TOKEN` and `CLIENT_ID` are both present, the existing Discord bot starts in the same Node process. If either is absent, the web API still starts and the Discord bot remains disabled.

Create a Wispbyte subdomain linked to the server's primary port. The backend listens on `0.0.0.0`; set `PORT` to the exact primary port shown in the Wispbyte panel if the platform does not inject `PORT` or `SERVER_PORT`. Use the HTTPS subdomain shown by Wispbyte as the Pages backend URL, without appending the port.

Set these environment variables in Wispbyte Startup:

- `OBFUSCATOR_API_SECRET`: a random secret of at least 32 characters. Use the exact same value in Cloudflare Pages.
- `WEB_ORIGINS`: `https://thodev.site,https://www.thodev.site` (remove `www` if that hostname is not used).
- `TDEV_WEB_MAX_SOURCE_BYTES`: defaults to `262144` (256 KiB) to fit the memory budget of a small shared host. Increase only after measuring RAM under concurrent bot and web jobs.
- `TDEV_WEB_MAX_QUEUED_JOBS`: defaults to `5`.
- `TDEV_WEB_MAX_CONCURRENT_JOBS`: defaults to `1`.
- `TDEV_WEB_MAX_PROCESSING_MS`: defaults to `180000`.
- `TDEV_WEB_RATE_LIMIT`: defaults to `8` jobs per client IP per minute.
- `TDEV_MEMORY_GUARD_MB`: defaults to `440` MB RSS; new web jobs are rejected when the Node process approaches this limit.

Keep the existing Discord variables and the `data/` directory if the bot is also running. Never commit `.env`, Discord tokens, the API secret, or `data/`.

## 2. Configure Cloudflare Pages

Keep the Pages project connected to this repository and deploy the `main` branch. The build output directory is the repository root (`.`); no build command is required. The `_routes.json` file limits Pages Functions to `/api/*`.

In Workers & Pages → Pages project → Settings → Environment variables, add the following for both Production and Preview if previews should work:

- `OBFUSCATOR_BACKEND_URL`: the HTTPS Wispbyte subdomain, for example `https://your-service.wispbyte.app`.
- `OBFUSCATOR_API_SECRET`: the exact same secret configured on Wispbyte.

Do not put either value in HTML or browser JavaScript. The browser only calls the same-origin `/api/obfuscate` route; the Pages Function attaches the backend secret server-side.

## 3. Verify

- Open `https://thodev.site/api/health`. It should return `{"ok":true,"service":"thodev-obfuscator"}`.
- Open `https://thodev.site/editor/`, paste a small Lua or Luau script, and select **Obfuscate**.
- The editor receives progress events and the final output only. It does not receive compiler, VM, cipher, or key-generation source.
- Check that `/functions/_lib/backend/obfuscator.js` and `/obfuscator.js` are not public URLs. They should return the normal not-found response because the backend source is not part of the static asset output.

## Architecture

`Browser → Cloudflare Pages /api/obfuscate → authenticated HTTPS proxy → Wispbyte Node API → worker thread → Lua/Luau obfuscator`

The Node API validates origin, bearer secret, request type, source size, queue capacity, and per-IP rate. It uses the existing worker and its memory limits. A disconnected browser cancels the associated worker. The public Pages function never imports the compiler and never returns its source.

## Runtime compatibility note

The obfuscator supports the dialects and syntax covered by its regression suite; no obfuscator can guarantee compatibility with every third-party Roblox executor or every custom runtime. The web UI does not add anti-debug punishment loops or executor-specific bypass behavior. Integrity failures should stop with a controlled error rather than an unbounded loop that can freeze a game.
