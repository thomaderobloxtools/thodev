(() => {
    "use strict";
    const rail = document.getElementById("workspace-tabs");
    if (!rail) return;
    const buttons = Array.from(rail.querySelectorAll("[data-workspace-tab]"));
    const panels = ["source", "output", "history"];
    const key = "tdev-obfuscation-history-v196";
    const $ = (id) => document.getElementById(id);
    function activate(id, focus) {
        if (!panels.includes(id)) return;
        buttons.forEach((button) => {
            const active = button.getAttribute("data-workspace-tab") === id;
            button.classList.toggle("is-active", active);
            button.setAttribute("aria-selected", active ? "true" : "false");
            button.tabIndex = active ? 0 : -1;
            if (active && focus) button.focus();
        });
        panels.forEach((name) => {
            const panel = $("workspace-panel-" + name);
            if (panel) panel.hidden = name !== id;
        });
        if (id === "history") renderHistory();
    }
    function bytes(value) {
        const n = Math.max(0, Number(value) || 0);
        return n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(2)} MB`;
    }
    function time(value) {
        try { return new Intl.DateTimeFormat("vi-VN", { timeZone: "Asia/Ho_Chi_Minh", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }).format(new Date(value)); }
        catch (_) { return new Date(value).toLocaleString(); }
    }
    function renderHistory() {
        const list = $("history-list");
        if (!list) return;
        let records = [];
        try { const parsed = JSON.parse(localStorage.getItem(key) || "[]"); if (Array.isArray(parsed)) records = parsed.slice(0, 40); } catch (_) {}
        list.replaceChildren();
        if (!records.length) {
            const empty = document.createElement("div"); empty.className = "history-empty";
            empty.textContent = window.TdevI18n?.getLanguage?.() === "en" ? "No obfuscation runs yet." : "Chưa có lần obfuscate nào.";
            list.appendChild(empty); return;
        }
        records.forEach((item, index) => {
            const card = document.createElement("article"); card.className = `history-item ${item.ok ? "is-success" : "is-failed"}`;
            const top = document.createElement("div"); top.className = "history-item-top";
            const title = document.createElement("strong"); title.textContent = item.ok ? (window.TdevI18n?.getLanguage?.() === "en" ? "Completed" : "Thành công") : (window.TdevI18n?.getLanguage?.() === "en" ? "Failed" : "Thất bại");
            const number = document.createElement("span"); number.className = "history-number"; number.textContent = `#${records.length-index}`; top.append(title, number);
            const meta = document.createElement("div"); meta.className = "history-meta";
            const fields = [["Input", bytes(item.sourceBytes)], ["Output", item.ok ? bytes(item.outputBytes) : "—"], ["Duration", item.durationMs < 1000 ? `${Number(item.durationMs).toFixed(0)} ms` : `${(Number(item.durationMs)/1000).toFixed(2)} s`]];
            fields.forEach(([label, value]) => { const span=document.createElement("span"), small=document.createElement("small"), strong=document.createElement("b"); small.textContent=label; strong.textContent=value; span.append(small,strong); meta.appendChild(span); });
            const stamp=document.createElement("time"); stamp.className="history-time"; stamp.textContent=`${time(item.timestamp)} (GMT+7)`; card.append(top,meta,stamp);
            if (!item.ok && item.error) { const error=document.createElement("p"); error.className="history-error"; error.textContent=String(item.error); card.appendChild(error); }
            list.appendChild(card);
        });
    }
    if (rail.dataset.enhancementsBound !== "1") {
        buttons.forEach((button) => button.addEventListener("click", () => activate(button.getAttribute("data-workspace-tab"), false)));
        rail.addEventListener("keydown", (event) => {
            if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
            let index=buttons.indexOf(document.activeElement); if(event.key==="Home")index=0; else if(event.key==="End")index=buttons.length-1; else index=(index+(event.key==="ArrowDown"?1:-1)+buttons.length)%buttons.length;
            event.preventDefault(); activate(buttons[index].getAttribute("data-workspace-tab"), true);
        });
    }
    const clear = $("clear-obfuscation-history");
    if (clear && !window.__TdevWorkspaceBound && !clear.dataset.fallbackBound) {
        clear.dataset.fallbackBound = "1";
        clear.addEventListener("click", () => {
            const english = window.TdevI18n?.getLanguage?.() === "en";
            if (!window.confirm(english ? "Clear all local history?" : "Xóa toàn bộ lịch sử trên thiết bị này?")) return;
            try { localStorage.removeItem(key); } catch (_) {}
            renderHistory();
        });
    }
    window.addEventListener("tdev-history-updated", renderHistory);
    window.addEventListener("tdev-language-change", renderHistory);
    if (!window.__TdevWorkspaceBound) activate("source", false);
    renderHistory();

    const status = $("status");
    const toast = $("toast");
    if (status && toast && !window.__TdevToastBound) {
        window.__TdevToastBound = true;
        toast.replaceChildren();
        const message = document.createElement("span"); message.className = "toast-message";
        const close = document.createElement("button"); close.type = "button"; close.className = "toast-close"; close.textContent = "×";
        close.setAttribute("aria-label", "Dismiss notification");
        let timer = 0;
        close.addEventListener("click", () => { clearTimeout(timer); toast.classList.remove("show"); });
        toast.append(message, close);
        const show = () => {
            const text = status.textContent.trim(); if (!text) return;
            message.textContent = window.TdevI18n?.translateDynamic?.(text) || text;
            toast.classList.toggle("toast-error", status.classList.contains("error"));
            toast.classList.toggle("toast-success", status.classList.contains("success"));
            toast.classList.add("show"); clearTimeout(timer); timer = setTimeout(() => toast.classList.remove("show"), 3000);
        };
        new MutationObserver(show).observe(status, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ["class"] });
    }

    if (typeof window.fetch === "function" && !window.__TdevFetchHistoryBound) {
        const nativeFetch = window.fetch.bind(window);
        window.__TdevFetchHistoryBound = true;
        window.fetch = function (resource, config) {
            const url = typeof resource === "string" ? resource : (resource && resource.url) || "";
            if (!String(url).includes("/api/obfuscate")) return nativeFetch(resource, config);
            const started = performance.now();
            let source = "";
            try { source = JSON.parse(config && config.body || "{}").source || ""; } catch (_) {}
            const demoSource = $("demo-source");
            const isDemo = !!(demoSource && source && source === demoSource.value);
            const sourceBytes = source ? new TextEncoder().encode(source).byteLength : 0;
            const nextConfig = { ...(config || {}) };
            const inherited = (typeof Request !== "undefined" && resource instanceof Request) ? resource.headers : undefined;
            const headers = new Headers(nextConfig.headers || inherited || undefined);
            headers.set("X-Tdev-Notice", "STOP USING DEVTOOLS FOR SKID");
            nextConfig.headers = headers;
            const recordResult = async (response, thrownError) => {
                if (isDemo) return;
                let data = {};
                if (response) { try { data = await response.clone().json(); } catch (_) {} }
                const ok = !!(response && response.ok && data && typeof data.obfuscated === "string" && data.obfuscated.length);
                const record = {
                    timestamp: Date.now(), ok, sourceBytes,
                    outputBytes: ok ? new TextEncoder().encode(data.obfuscated).byteLength : 0,
                    durationMs: performance.now() - started,
                    error: ok ? "" : String(thrownError && thrownError.message || data.error || (response ? `HTTP ${response.status}` : "Network error")).slice(0, 220)
                };
                let records = [];
                try { records = JSON.parse(localStorage.getItem(key) || "[]"); if (!Array.isArray(records)) records = []; } catch (_) { records = []; }
                records.unshift(record);
                try { localStorage.setItem(key, JSON.stringify(records.slice(0, 40))); } catch (_) {}
                window.dispatchEvent(new CustomEvent("tdev-history-updated"));
                if (ok) activate("output", false);
            };
            return Promise.resolve(nativeFetch(resource, nextConfig)).then(async (response) => {
                await recordResult(response, null);
                return response;
            }).catch(async (error) => {
                await recordResult(null, error);
                throw error;
            });
        };
    }

})();
