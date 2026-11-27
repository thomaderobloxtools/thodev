(() => {
    "use strict";
    const SETTINGS_KEY = "tdev-workspace-settings-v1";
    const defaults = { autoCopyOutput: false, autoDeleteHistory: false, standardOutput: false };
    let settings = { ...defaults };
    try { const stored = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}"); for (const key of Object.keys(defaults)) settings[key] = stored[key] === true; } catch (_) {}
    const toast = document.getElementById("toast");
    let toastTimer = 0;
    function notify(message, kind = "success") {
        if (!toast) return;
        const target = toast.querySelector(".toast-message") || toast;
        target.textContent = String(message || "");
        toast.classList.toggle("toast-success", kind === "success");
        toast.classList.toggle("toast-error", kind === "error");
        toast.classList.add("show");
        window.clearTimeout(toastTimer);
        toastTimer = window.setTimeout(() => toast.classList.remove("show"), 3200);
    }
    async function copyText(value) {
        const text = String(value || "");
        if (!text) return false;
        if (window.isSecureContext && navigator.clipboard?.writeText) { try { await navigator.clipboard.writeText(text); return true; } catch (_) {} }
        const area = document.createElement("textarea");
        area.value = text;
        area.setAttribute("readonly", "");
        area.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0";
        document.body.appendChild(area);
        area.select();
        area.setSelectionRange(0, text.length);
        let copied = false;
        try { copied = document.execCommand("copy"); } catch (_) {}
        area.remove();
        return copied;
    }
    function persistSettings() {
        try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch (_) {}
        document.querySelectorAll("[data-setting-key]").forEach((button) => {
            const key = button.getAttribute("data-setting-key");
            const enabled = settings[key] === true;
            button.setAttribute("aria-checked", enabled ? "true" : "false");
            button.classList.toggle("is-enabled", enabled);
        });
        const output = document.getElementById("lua-output");
        if (output) output.wrap = settings.standardOutput ? "off" : "soft";
    }
    window.TdevSettings = { get(key) { return settings[key] === true; }, copy: copyText, notify, all() { return { ...settings }; } };
    document.querySelectorAll("[data-setting-key]").forEach((button) => button.addEventListener("click", () => {
        const key = button.getAttribute("data-setting-key");
        if (!(key in defaults)) return;
        settings[key] = !settings[key];
        persistSettings();
        const label = button.closest(".settings-row")?.querySelector(".settings-copy strong")?.textContent || "Cài đặt";
        notify(`${label}: ${settings[key] ? "Đã bật" : "Đã tắt"}.`);
    }));
    persistSettings();
    document.querySelectorAll("[data-copy-script]").forEach((button) => button.addEventListener("click", async () => {
        const code = button.closest(".support-script-card")?.querySelector("pre code")?.textContent || "";
        const copied = await copyText(code);
        notify(copied ? "Đã sao chép kịch bản vào clipboard." : "Không thể sao chép. Hãy kiểm tra quyền clipboard của trình duyệt.", copied ? "success" : "error");
        if (copied) {
            button.classList.add("is-copied");
            const label = button.querySelector("span");
            const old = label?.textContent;
            if (label) label.textContent = "Đã sao chép";
            window.setTimeout(() => { button.classList.remove("is-copied"); if (label && old) label.textContent = old; }, 1500);
        }
    }));

    const overlay = document.getElementById("app-captcha-overlay");
    const widgetContainer = document.getElementById("app-turnstile-widget");
    const feedback = document.getElementById("app-captcha-feedback");
    const retryButton = document.getElementById("app-captcha-retry");
    const siteKey = document.querySelector('meta[name="cf-turnstile-site-key"]')?.content?.trim() || "";
    const appButton = document.getElementById("obfuscate-button");
    let widgetId = null, appUnlocked = false, renderAttempt = 0, renderTimer = 0, verifyBusy = false, captchaRun = 0;
    function setFeedback(message, kind = "") {
        if (!feedback) return;
        feedback.textContent = message;
        feedback.classList.toggle("is-error", kind === "error");
        feedback.classList.toggle("is-success", kind === "success");
    }
    function hideGate() {
        if (!overlay) return;
        overlay.hidden = true;
        overlay.setAttribute("aria-hidden", "true");
        document.documentElement.classList.remove("captcha-active");
    }
    function clearWidget() {
        window.clearTimeout(renderTimer);
        if (widgetId !== null && window.turnstile?.remove) { try { window.turnstile.remove(widgetId); } catch (_) {} }
        widgetId = null;
        if (widgetContainer) widgetContainer.replaceChildren();
    }
    async function endServerSession() {
        try { await fetch("/api/verify-captcha", { method: "POST", credentials: "same-origin", keepalive: true, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "end" }) }); } catch (_) {}
    }
    function lockApp() {
        appUnlocked = false;
        window.__TdevAppCaptchaUnlocked = false;
        clearWidget();
        hideGate();
        endServerSession();
    }
    async function acceptToken(token, run) {
        if (!token || verifyBusy || run !== captchaRun) return;
        verifyBusy = true;
        setFeedback("Đang xác minh với máy chủ…");
        try {
            const response = await fetch("/api/verify-captcha", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }) });
            const data = await response.json().catch(() => ({}));
            if (!response.ok || data.success !== true) throw new Error(data.error || "Bạn chưa hoàn thành captcha, vui lòng xác minh lại.");
            if (run !== captchaRun || location.hash !== "#app") return;
            appUnlocked = true;
            window.__TdevAppCaptchaUnlocked = true;
            setFeedback("Xác minh thành công. Đang mở Tdev VM…", "success");
            clearWidget();
            window.setTimeout(hideGate, 220);
        } catch (error) {
            setFeedback(String(error?.message || "Bạn chưa hoàn thành captcha, vui lòng xác minh lại."), "error");
            if (window.turnstile && widgetId !== null) { try { window.turnstile.reset(widgetId); } catch (_) {} }
        } finally { verifyBusy = false; }
    }
    function renderTurnstile() {
        const run = ++captchaRun;
        if (!overlay || overlay.hidden) return;
        if (!siteKey || siteKey === "PASTE_TURNSTILE_SITE_KEY_HERE") {
            setFeedback("Chưa cấu hình Turnstile Site Key. Hãy thêm Site Key của Cloudflare vào thẻ meta trong index.html.", "error");
            if (retryButton) retryButton.hidden = false;
            return;
        }
        if (!window.turnstile || !widgetContainer) {
            renderAttempt += 1;
            if (renderAttempt <= 35) { setFeedback("Đang kết nối Cloudflare Turnstile…"); renderTimer = window.setTimeout(renderTurnstile, 300); }
            else { setFeedback("Không tải được CAPTCHA. Kiểm tra mạng hoặc tiện ích chặn script rồi thử lại.", "error"); if (retryButton) retryButton.hidden = false; }
            return;
        }
        clearWidget();
        try {
            widgetId = window.turnstile.render(widgetContainer, {
                sitekey: siteKey, theme: "dark", size: "normal", action: "tdev_app", retry: "auto", refreshExpired: "auto",
                callback: (token) => acceptToken(token, run),
                "expired-callback": () => setFeedback("Mã xác minh đã hết hạn. Đang làm mới CAPTCHA…", "error"),
                "error-callback": () => { setFeedback("Xác minh gặp lỗi hoặc bị chặn. Vui lòng thử tải lại CAPTCHA.", "error"); if (retryButton) retryButton.hidden = false; return true; }
            });
        } catch (_) { setFeedback("Không thể hiển thị CAPTCHA. Vui lòng thử tải lại.", "error"); if (retryButton) retryButton.hidden = false; }
    }
    function enterApp() {
        appUnlocked = false;
        window.__TdevAppCaptchaUnlocked = false;
        if (!overlay) return;
        overlay.hidden = false;
        overlay.setAttribute("aria-hidden", "false");
        document.documentElement.classList.add("captcha-active");
        renderAttempt = 0;
        if (retryButton) retryButton.hidden = true;
        setFeedback("Đang tải xác minh Cloudflare…");
        window.clearTimeout(renderTimer);
        renderTurnstile();
    }
    window.__TdevReverifyCaptcha = () => {
        if (location.hash !== "#app") return;
        appUnlocked = false;
        window.__TdevAppCaptchaUnlocked = false;
        if (overlay?.hidden) enterApp();
        setFeedback("Bạn chưa hoàn thành captcha, vui lòng xác minh lại.", "error");
    };
    function syncRoute() {
        if (location.hash === "#app") { if (!appUnlocked && overlay?.hidden) enterApp(); }
        else if (appUnlocked || (overlay && !overlay.hidden)) { captchaRun += 1; lockApp(); }
    }
    if (retryButton) retryButton.addEventListener("click", () => { clearWidget(); renderAttempt = 0; renderTurnstile(); });
    if (appButton) appButton.addEventListener("click", (event) => {
        if (location.hash !== "#app" || !appUnlocked) {
            event.preventDefault(); event.stopImmediatePropagation();
            notify("Bạn chưa hoàn thành captcha, vui lòng xác minh lại.", "error");
            if (location.hash === "#app" && overlay?.hidden) enterApp();
            setFeedback("Bạn chưa hoàn thành captcha, vui lòng xác minh lại.", "error");
        }
    }, true);
    window.addEventListener("hashchange", syncRoute);
    window.addEventListener("pageshow", (event) => { if (event.persisted && location.hash === "#app") { appUnlocked = false; window.__TdevAppCaptchaUnlocked = false; enterApp(); } else syncRoute(); });
    window.addEventListener("pagehide", () => { if (location.hash === "#app") endServerSession(); });
    syncRoute();
})();
