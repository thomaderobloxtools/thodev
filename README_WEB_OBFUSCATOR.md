# Toobf

## Source and deployment
- Source of truth: GitHub repository `thomaderobloxtools/thodev`, production branch `main`.
- Hosting: Cloudflare Pages, repository root as the build output, no build command.
- Routes: `/` landing page, `/editor/` Lua/Luau editor, `/api/obfuscate` server-side obfuscation API.
- Keep the current Discord login/session configuration and Cloudflare bindings/secrets intact. Pages Functions live under `functions/`; static assets live under `assets/`.

## Architecture and security
- The browser receives only the interface, editor, styles and normal static assets. The compiler, VM, transforms, cipher and build-key logic stay server-side in `functions/_lib/backend/`.
- The editor calls the same-origin `/api/obfuscate` endpoint. Never move backend compiler code, authorization rules, API keys or secrets into public HTML, CSS or JavaScript.
- Keep Discord session validation, same-origin checks, per-account limits and D1 quota enforcement on the server. The Pastefy API key must remain a server-side Secret; keep the `PASTE_QUOTA_DB` binding.
- Raw-link quotas are independent: 20 successful creations per Vietnam calendar day, resetting at 00:00 Asia/Ho_Chi_Minh (UTC+7), and up to 100 saved history entries. Deleting links frees history capacity but does not refund the daily creation quota.
- Obfuscated Lua must run on the user's device and can ultimately be inspected. Obfuscation is a deterrent, not encryption for secrets.
- Pages Free can host the static site, but its 10 ms CPU allowance is not enough for the current compiler. Actual obfuscation requires a suitable paid Workers/Pages CPU limit (the current deployment guidance is at least 30 seconds).
- Cloudflare Pages does not run the long-lived Discord Gateway bot. Keep bot hosting separate from the website.

## Rules for future code changes
1. Read this file and inspect the current source before editing. Preserve working behavior; make only the requested changes and avoid unnecessary rewrites.
2. Always minify CSS to exactly one physical line.
3. Long JavaScript files should be minified to one physical line when safe. Preserve template-string contents, regular expressions and line-sensitive behavior; parse-check every changed JavaScript file.
4. Check the affected flows and run `npm run check` plus relevant tests when available. Use GitHub Actions when a meaningful automated check is needed, but do not edit workflow files for UI-only changes. Do not change obfuscation protection or its Actions pipeline unless that is the requested scope.
5. Keep the interface restrained and polished. Avoid excessive glow, neon, gradients, animated effects, oversized cards or an obviously AI-generated look.
6. When renaming versioned assets, use uppercase random names. CSS filenames use `styles` + random uppercase letters + exactly five digits + `.css`. JS asset names should be random uppercase letters without describing the file's purpose. Update every HTML reference and relevant syntax-check path; do not rely on query-string cache busting.
7. Workspace file names and source must persist in the existing browser IndexedDB store. Never clear or replace saved workspace data as part of a UI change.

## Local checks
- `npm run check` checks JavaScript syntax.
- `npm run test:editor-ui` runs browser smoke tests for editor startup, workspace persistence, Monaco highlighting, diagnostics, compiler controls and raw-link flows.
- Production deployment and third-party Roblox executor compatibility must be verified separately from local checks.
