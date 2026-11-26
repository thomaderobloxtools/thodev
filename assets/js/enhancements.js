(() => {
    "use strict";

    const $ = (id) => document.getElementById(id);
    const input = $("lua-input");
    const output = $("lua-output");
    const uploadButton = $("upload-file");
    const fileInput = $("lua-file-input");
    const copyOutputButton = $("copy-button");
    const obfuscateButton = $("obfuscate-button");
    const copyInputButton = $("copy-input");
    const clearInputButton = $("clear-input");
    const saveButton = $("save-progress");
    const draftState = $("draft-state");
    const status = $("status");
    const editor = input ? input.closest(".input-editor") : null;
    const highlight = $("syntax-highlight");
    const lineNumbers = $("line-numbers");
    const marker = "-- Obfuscator by tdev v1.9 [thodev.site]";
    const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;
    const MAX_HIGHLIGHT_CHARS = 360000;
    const DB_NAME = "tdev-vm-editor-v17";
    const DB_STORE = "drafts";
    const SAVE_FLAG = "tdev-vm-save-enabled-v17";
    const originalCopyText = copyOutputButton ? copyOutputButton.textContent : "Copy";

    function setStatus(message, kind = "") {
        if (!status) return;
        status.textContent = window.TdevI18n?.translateDynamic?.(message) || message;
        status.classList.toggle("error", kind === "error");
        status.classList.toggle("success", kind === "success");
    }

    function setDraftState(message, kind = "") {
        if (!draftState) return;
        draftState.textContent = window.TdevI18n?.translateDynamic?.(message) || message;
        draftState.classList.toggle("is-saving", kind === "saving");
        draftState.classList.toggle("is-saved", kind === "saved");
        draftState.classList.toggle("is-error", kind === "error");
    }

    const undoButton = $("undo-input");
    const redoButton = $("redo-input");
    const undoStack = [];
    const redoStack = [];
    const MAX_HISTORY_STEPS = 40;
    const MAX_HISTORY_CHARS = 5 * 1024 * 1024;
    let historyCurrent = null;
    let historyApplying = false;

    function readEditorSnapshot() {
        return {
            value: input ? input.value : "",
            start: input ? input.selectionStart : 0,
            end: input ? input.selectionEnd : 0,
            direction: input ? input.selectionDirection : "none"
        };
    }

    function pushHistory(stack, snapshot, force = false) {
        if (!snapshot || (!force && snapshot.value.length > MAX_HISTORY_CHARS)) return;
        if (snapshot.value.length > MAX_HISTORY_CHARS) stack.length = 0;
        stack.push(snapshot);
        while (stack.length > MAX_HISTORY_STEPS) stack.shift();
        let total = stack.reduce((sum, item) => sum + item.value.length, 0);
        while (stack.length > 1 && total > MAX_HISTORY_CHARS) {
            total -= stack[0].value.length;
            stack.shift();
        }
    }

    function updateHistoryButtons() {
        if (undoButton) undoButton.disabled = undoStack.length === 0;
        if (redoButton) redoButton.disabled = redoStack.length === 0;
    }

    function setEditorValue(value, forceSnapshot = false) {
        if (!input || input.value === value) return;
        if (forceSnapshot && historyCurrent) pushHistory(undoStack, historyCurrent, true);
        redoStack.length = 0;
        historyApplying = true;
        input.value = value;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        historyCurrent = readEditorSnapshot();
        historyApplying = false;
        updateHistoryButtons();
        input.focus();
        input.setSelectionRange(0, 0);
        input.scrollTop = 0;
        input.scrollLeft = 0;
    }

    function moveHistory(from, to) {
        if (!input || !from.length) return;
        pushHistory(to, readEditorSnapshot(), true);
        const snapshot = from.pop();
        historyApplying = true;
        input.value = snapshot.value;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        const start = Math.max(0, Math.min(snapshot.start, input.value.length));
        const end = Math.max(start, Math.min(snapshot.end, input.value.length));
        try { input.setSelectionRange(start, end, snapshot.direction || "none"); } catch (_) {}
        historyCurrent = readEditorSnapshot();
        historyApplying = false;
        updateHistoryButtons();
        input.focus();
    }

    if (input) {
        historyCurrent = readEditorSnapshot();
        input.addEventListener("input", () => {
            const next = readEditorSnapshot();
            if (historyApplying) {
                historyCurrent = next;
                updateHistoryButtons();
                return;
            }
            if (historyCurrent && next.value !== historyCurrent.value) {
                pushHistory(undoStack, historyCurrent);
                redoStack.length = 0;
            }
            historyCurrent = next;
            updateHistoryButtons();
        });
    }
    if (undoButton) undoButton.addEventListener("click", () => moveHistory(undoStack, redoStack));
    if (redoButton) redoButton.addEventListener("click", () => moveHistory(redoStack, undoStack));
    updateHistoryButtons();

    async function writeClipboard(text) {
        if (window.isSecureContext && navigator.clipboard && navigator.clipboard.writeText) {
            try {
                await navigator.clipboard.writeText(text);
                return true;
            } catch (_) {}
        }
        const temp = document.createElement("textarea");
        temp.value = text;
        temp.setAttribute("readonly", "");
        temp.style.cssText = "position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0";
        document.body.appendChild(temp);
        temp.focus();
        temp.select();
        temp.setSelectionRange(0, temp.value.length);
        let result = false;
        try { result = document.execCommand("copy"); } catch (_) { result = false; }
        temp.remove();
        return result;
    }

    function prepareOutputForCopy(value) {
        let text = String(value ?? "").replace(/^\uFEFF/, "").trim();
        if (text.startsWith(marker)) text = text.slice(marker.length);
        text = text.replace(/^[\s\uFEFF]+/, "").replace(/\r\n?/g, "\n").replace(/[\n\u2028\u2029]+/g, " ").replace(/[\t\f\v ]+/g, " ").trim();
        return text ? marker + "\n" + text : "";
    }

    // Avoid constructing a huge JSON request when the compiler's source limit is exceeded.
    // Character length is a safe early lower bound; TextEncoder is used only for buffers <= 5 MiB.
    const MAX_SOURCE_BYTES = 5 * 1024 * 1024;
    if (obfuscateButton && input) {
        obfuscateButton.addEventListener("click", (event) => {
            const value = input.value;
            const tooLarge = value.length > MAX_SOURCE_BYTES || new TextEncoder().encode(value).byteLength > MAX_SOURCE_BYTES;
            if (!tooLarge) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            setStatus("Source vượt giới hạn xử lý 5 MiB của Tdev VM 1.9. File lớn vẫn có thể nạp để xem/sửa, nhưng hiện chưa thể obfuscate trên cấu hình Worker này.", "error");
        }, true);
    }

    // Upload is capped at 100 MiB in the browser. The current Pages compiler endpoint
    // intentionally retains a separate 5 MiB processing limit because it builds an AST in memory.
    if (uploadButton && fileInput && input) {
        uploadButton.addEventListener("click", () => fileInput.click());
        fileInput.addEventListener("change", async () => {
            const file = fileInput.files && fileInput.files[0];
            if (!file) return;
            const extension = file.name.split(".").pop().toLowerCase();
            if (!["lua", "luau", "txt"].includes(extension)) {
                setStatus("Chỉ hỗ trợ file .lua, .luau hoặc .txt.", "error");
                fileInput.value = "";
                return;
            }
            if (file.size > MAX_UPLOAD_BYTES) {
                setStatus("File vượt giới hạn upload 100 MB.", "error");
                fileInput.value = "";
                return;
            }
            if (file.size > 20 * 1024 * 1024 && !window.confirm(window.TdevI18n?.t?.("largeUploadConfirm") || "This file is large. Continue?")) {
                fileInput.value = "";
                return;
            }
            uploadButton.disabled = true;
            const oldLabel = uploadButton.innerHTML;
            uploadButton.textContent = window.TdevI18n?.t?.("readingFile") || "Reading file…";
            try {
                const content = await file.text();
                setEditorValue(content, true);
                if (content.length <= MAX_HIGHLIGHT_CHARS) {
                    if (highlight) scheduleHighlight();
                } else {
                    if (editor) editor.classList.add("is-plain");
                    if (highlight) highlight.textContent = "";
                    
                    input.scrollTop = 0;
                    input.scrollLeft = 0;
                    if (saveEnabled) queueDraftSave();
                }
                input.focus();
                input.setSelectionRange(0, 0);
                input.scrollTop = 0;
                input.scrollLeft = 0;
                const compilerNotice = file.size > 5 * 1024 * 1024 ? " Compiler hiện xử lý tối đa 5 MiB mỗi lần." : "";
                setStatus(`Đã nạp ${file.name} (${(file.size / 1048576).toFixed(2)} MiB).${compilerNotice}`, "success");
            } catch (_) {
                setStatus("Không thể đọc file. File có thể quá lớn hoặc trình duyệt hết bộ nhớ.", "error");
            } finally {
                uploadButton.disabled = false;
                uploadButton.innerHTML = oldLabel;
                fileInput.value = "";
            }
        });
    }

    // The output textarea wraps visually; clipboard content remains compact with one header line.
    if (copyOutputButton && output) {
        copyOutputButton.addEventListener("click", async (event) => {
            event.preventDefault();
            event.stopImmediatePropagation();
            const copyText = prepareOutputForCopy(output.value);
            if (!copyText) {
                setStatus("Chưa có output để copy.", "error");
                return;
            }
            copyOutputButton.disabled = true;
            try {
                if (!await writeClipboard(copyText)) throw new Error("Clipboard unavailable");
                copyOutputButton.textContent = "✓ Đã copy";
                copyOutputButton.classList.add("copied");
                setStatus("Đã copy output: header riêng, code minify một dòng.", "success");
            } catch (_) {
                setStatus("Không thể copy tự động. Hãy chọn output rồi nhấn Ctrl+C.", "error");
            } finally {
                copyOutputButton.disabled = false;
                window.setTimeout(() => {
                    copyOutputButton.textContent = originalCopyText;
                    copyOutputButton.classList.remove("copied");
                }, 1800);
            }
        }, true);
    }

    if (copyInputButton && input) {
        copyInputButton.addEventListener("click", async () => {
            if (!input.value) {
                setStatus("Input đang trống.", "error");
                return;
            }
            if (await writeClipboard(input.value)) {
                copyInputButton.classList.add("is-done");
                setStatus("Đã sao chép toàn bộ input.", "success");
                window.setTimeout(() => copyInputButton.classList.remove("is-done"), 1300);
            } else setStatus("Trình duyệt không cấp quyền clipboard.", "error");
        });
    }

    const clearModal = $("clear-modal");
    const clearCancel = $("clear-cancel");
    const clearConfirm = $("clear-confirm");
    let focusBeforeClearModal = null;

    function closeClearModal() {
        if (!clearModal || clearModal.hidden) return;
        clearModal.classList.remove("is-open");
        clearModal.setAttribute("aria-hidden", "true");
        window.setTimeout(() => { clearModal.hidden = true; }, 180);
        if (focusBeforeClearModal && typeof focusBeforeClearModal.focus === "function") focusBeforeClearModal.focus();
    }

    function openClearModal() {
        if (!clearModal || !input || !input.value) return;
        focusBeforeClearModal = document.activeElement;
        clearModal.hidden = false;
        clearModal.setAttribute("aria-hidden", "false");
        requestAnimationFrame(() => {
            clearModal.classList.add("is-open");
            if (clearCancel) clearCancel.focus();
        });
    }

    if (clearInputButton && input) {
        clearInputButton.addEventListener("click", (event) => {
            event.preventDefault();
            event.stopImmediatePropagation();
            openClearModal();
        }, true);
    }
    if (clearCancel) clearCancel.addEventListener("click", closeClearModal);
    if (clearModal) {
        clearModal.addEventListener("click", (event) => { if (event.target === clearModal) closeClearModal(); });
        clearModal.addEventListener("keydown", (event) => {
            if (event.key === "Escape") { event.preventDefault(); closeClearModal(); }
            if (event.key === "Tab") {
                const controls = [clearCancel, clearConfirm].filter(Boolean);
                if (!controls.length) return;
                const first = controls[0], last = controls[controls.length - 1];
                if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
                else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
            }
        });
    }
    if (clearConfirm && input) {
        clearConfirm.addEventListener("click", () => {
            setEditorValue("", true);
            closeClearModal();
            setStatus("Đã xóa toàn bộ input. Có thể nhấn Undo để khôi phục.", "success");
        });
    }

    // IndexedDB keeps drafts on this browser/device; no IP lookup or server upload is used.
    let dbPromise = null;
    let saveTimer = 0;
    let saveEnabled = false;

    function openDraftDb() {
        if (!("indexedDB" in window)) return Promise.reject(new Error("IndexedDB unavailable"));
        if (dbPromise) return dbPromise;
        dbPromise = new Promise((resolve, reject) => {
            const request = indexedDB.open(DB_NAME, 1);
            request.onupgradeneeded = () => {
                const db = request.result;
                if (!db.objectStoreNames.contains(DB_STORE)) db.createObjectStore(DB_STORE);
            };
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error || new Error("Cannot open draft database"));
            request.onblocked = () => reject(new Error("Draft database blocked"));
        });
        return dbPromise;
    }

    async function putDraft(value) {
        const db = await openDraftDb();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(DB_STORE, "readwrite");
            tx.objectStore(DB_STORE).put({ value, updatedAt: Date.now() }, "input");
            tx.oncomplete = () => resolve(true);
            tx.onerror = () => reject(tx.error || new Error("Draft save failed"));
            tx.onabort = () => reject(tx.error || new Error("Draft save aborted"));
        });
    }

    async function getDraft() {
        const db = await openDraftDb();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(DB_STORE, "readonly");
            const request = tx.objectStore(DB_STORE).get("input");
            request.onsuccess = () => resolve(request.result || null);
            request.onerror = () => reject(request.error || new Error("Draft restore failed"));
        });
    }

    async function saveDraftNow() {
        if (!saveEnabled || !input) return;
        setDraftState("Đang lưu…", "saving");
        try {
            await putDraft(input.value);
            setDraftState("Đã lưu trên thiết bị", "saved");
        } catch (_) {
            setDraftState("Không đủ dung lượng lưu nháp", "error");
        }
    }

    function queueDraftSave() {
        if (!saveEnabled) return;
        window.clearTimeout(saveTimer);
        setDraftState("Có thay đổi chưa lưu", "saving");
        saveTimer = window.setTimeout(saveDraftNow, 650);
    }

    async function restoreDraft() {
        try {
            const record = await getDraft();
            if (!record || typeof record.value !== "string" || !record.value || input.value) return;
            input.value = record.value;
            if (record.value.length <= MAX_HIGHLIGHT_CHARS) input.dispatchEvent(new Event("input", { bubbles: true }));
            else {
                if (editor) editor.classList.add("is-plain");
                if (highlight) highlight.textContent = "";
                
            }
            setDraftState("Đã khôi phục bản nháp", "saved");
            setStatus("Đã khôi phục input được lưu trên thiết bị này.", "success");
        } catch (_) {
            setDraftState("Không thể khôi phục bản nháp", "error");
        }
    }

    if (saveButton && input) {
        try { saveEnabled = localStorage.getItem(SAVE_FLAG) === "1"; } catch (_) { saveEnabled = false; }
        saveButton.classList.toggle("is-active", saveEnabled);
        saveButton.setAttribute("aria-pressed", saveEnabled ? "true" : "false");
        if (saveEnabled) {
            saveButton.title = "Đang lưu nháp cục bộ trên thiết bị này";
            restoreDraft();
            setDraftState("Lưu cục bộ đang bật", "saved");
        }
        saveButton.addEventListener("click", async () => {
            saveEnabled = !saveEnabled;
            saveButton.classList.toggle("is-active", saveEnabled);
            saveButton.setAttribute("aria-pressed", saveEnabled ? "true" : "false");
            if (saveEnabled) {
                try { localStorage.setItem(SAVE_FLAG, "1"); } catch (_) {}
                saveButton.title = "Đang lưu nháp cục bộ trên thiết bị này";
                setDraftState("Đang bật lưu tiến trình…", "saving");
                await saveDraftNow();
            } else {
                try { localStorage.removeItem(SAVE_FLAG); } catch (_) {}
                window.clearTimeout(saveTimer);
                saveButton.title = "Lưu tiến trình trên thiết bị này";
                setDraftState("Lưu cục bộ đang tắt");
            }
        });
    }

    if (input) input.addEventListener("input", queueDraftSave);
    window.addEventListener("pagehide", () => {
        if (saveEnabled && input && input.value) putDraft(input.value).catch(() => {});
    });

    // Lightweight one-pass Lua/Luau syntax highlighter. Large buffers switch to plain text.
    const keywords = new Set(["and", "break", "continue", "do", "else", "elseif", "end", "export", "false", "for", "function", "if", "in", "local", "nil", "not", "or", "repeat", "return", "then", "true", "type", "typeof", "until", "while"]);
    const builtins = new Set(["assert", "collectgarbage", "error", "getmetatable", "ipairs", "next", "pairs", "pcall", "print", "rawequal", "rawget", "rawset", "select", "setmetatable", "tonumber", "tostring", "type", "unpack", "xpcall", "warn", "require", "game", "workspace", "script", "Instance", "Enum", "Vector2", "Vector3", "CFrame", "UDim", "UDim2", "Color3", "BrickColor", "TweenInfo", "task", "UserInputService", "RunService", "Players", "math", "string", "table", "coroutine", "debug", "os"]);
    const operators = new Set(["+", "-", "*", "/", "%", "^", "#", "=", "==", "~=", "<", ">", "<=", ">=", "..", "...", "//", "+=", "-=", "*=", "/=", "%=", "^=", "..=", "//=", "::", "->", "&", "|", "~", "<<", ">>"]);

    const escapeHtml = (value) => value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[c]);
    const isSpace = (c) => c === " " || c === "\t" || c === "\n" || c === "\r" || c === "\f" || c === "\v";
    const isIdStart = (c) => !!c && /[A-Za-z_]/.test(c);
    const isId = (c) => !!c && /[A-Za-z0-9_]/.test(c);
    const isDigit = (c) => !!c && c >= "0" && c <= "9";

    function longBracketEnd(source, start) {
        if (source[start] !== "[") return null;
        let p = start + 1;
        while (source[p] === "=") p++;
        if (source[p] !== "[") return null;
        const close = "]" + "=".repeat(p - start - 1) + "]";
        const end = source.indexOf(close, p + 1);
        return { end: end < 0 ? source.length : end + close.length };
    }

    function renderHighlight(source) {
        if (!highlight || !editor) return;
        if (source.length > MAX_HIGHLIGHT_CHARS) {
            editor.classList.add("is-plain");
            highlight.textContent = "";
            
            return;
        }
        editor.classList.remove("is-plain");
        
        let out = "";
        let i = 0;
        while (i < source.length) {
            const start = i;
            const ch = source[i];
            if (ch === "-" && source[i + 1] === "-") {
                const lb = longBracketEnd(source, i + 2);
                if (lb) i = lb.end;
                else {
                    i += 2;
                    while (i < source.length && source[i] !== "\n" && source[i] !== "\r") i++;
                }
                out += `<span class="lua-comment">${escapeHtml(source.slice(start, i))}</span>`;
                continue;
            }
            if (ch === "'" || ch === '"') {
                const quote = ch;
                i++;
                while (i < source.length) {
                    if (source[i] === "\\") { i = Math.min(source.length, i + 2); continue; }
                    if (source[i] === quote) { i++; break; }
                    i++;
                }
                out += `<span class="lua-string">${escapeHtml(source.slice(start, i))}</span>`;
                continue;
            }
            const lb = ch === "[" ? longBracketEnd(source, i) : null;
            if (lb) {
                i = lb.end;
                out += `<span class="lua-string">${escapeHtml(source.slice(start, i))}</span>`;
                continue;
            }
            if (isIdStart(ch)) {
                i++;
                while (i < source.length && isId(source[i])) i++;
                const word = source.slice(start, i);
                let next = i;
                while (next < source.length && isSpace(source[next])) next++;
                let cls = "lua-variable";
                if (keywords.has(word)) cls = "lua-keyword";
                else if (builtins.has(word)) cls = "lua-builtin";
                else if (source[next] === "(") cls = "lua-function";
                else if (source[start - 1] === "." || source[start - 1] === ":") cls = "lua-property";
                out += `<span class="${cls}">${escapeHtml(word)}</span>`;
                continue;
            }
            if (isDigit(ch) || (ch === "." && isDigit(source[i + 1]))) {
                i++;
                while (i < source.length && /[A-Za-z0-9_.]/.test(source[i])) i++;
                if ((source[i] === "+" || source[i] === "-") && /[eEpP]/.test(source[i - 1] || "")) {
                    i++;
                    while (i < source.length && isDigit(source[i])) i++;
                }
                out += `<span class="lua-number">${escapeHtml(source.slice(start, i))}</span>`;
                continue;
            }
            const op = ["...", "//=", "..=", "<<", ">>", "==", "~=", "<=", ">=", "//", "..", "::", "->", "+=", "-=", "*=", "/=", "%=", "^="].find((item) => source.startsWith(item, i));
            if (op || operators.has(ch)) {
                i += op ? op.length : 1;
                out += `<span class="lua-operator">${escapeHtml(source.slice(start, i))}</span>`;
                continue;
            }
            i++;
            out += escapeHtml(ch);
        }
        highlight.innerHTML = out || " ";
    }

    let highlightFrame = 0;
    function scheduleHighlight() {
        if (!input || !highlight) return;
        if (highlightFrame) cancelAnimationFrame(highlightFrame);
        highlightFrame = requestAnimationFrame(() => {
            highlightFrame = 0;
            renderHighlight(input.value);
        });
    }

    if (input && highlight) {
        input.addEventListener("input", scheduleHighlight);
        input.addEventListener("scroll", () => {
            highlight.style.transform = `translate3d(${-input.scrollLeft}px,${-input.scrollTop}px,0)`;
            if (lineNumbers) lineNumbers.scrollTop = input.scrollTop;
        }, { passive: true });
        scheduleHighlight();
    }

    // Deterministic pure Lua 5.1 sample shared with the home preview and OneCompiler.
    const APP_EXAMPLE = `local function clamp(value, minimum, maximum)
    if value < minimum then return minimum end
    if value > maximum then return maximum end
    return value
end

local function average(values)
    local total = 0
    for index = 1, #values do
        total = total + values[index]
    end
    if #values == 0 then return 0 end
    return total / #values
end

local function makeCounter(start)
    local current = start
    return function(step)
        current = current + step
        return current
    end
end

local inventory = {
    {name = "Notebook", price = 18, stock = 12},
    {name = "Pencil", price = 3, stock = 40},
    {name = "Backpack", price = 32, stock = 7},
    {name = "Ruler", price = 5, stock = 16}
}

local totalItems = 0
local totalValue = 0
local names = {}
for index, item in ipairs(inventory) do
    totalItems = totalItems + item.stock
    totalValue = totalValue + item.price * item.stock
    names[index] = item.name
end

local stepCounter = makeCounter(0)
local recentTotal = 0
for index = 1, 5 do
    recentTotal = stepCounter(index)
end

local discountRate = 0.10
local discountedValue = clamp(totalValue * (1 - discountRate), 0, totalValue)
local report = {
    itemCount = #inventory,
    units = totalItems,
    averagePrice = average({18, 3, 32, 5}),
    fullValue = totalValue,
    discountedValue = discountedValue
}

print("Inventory report")
for key, value in pairs(report) do
    print(key, value)
end
print("Products: " .. table.concat(names, ", "))
print("Counter result: " .. recentTotal)`;

    const loadExampleButton = $("load-example");
    if (loadExampleButton && input) {
        loadExampleButton.addEventListener("click", (event) => {
            event.preventDefault();
            event.stopImmediatePropagation();
            setEditorValue(APP_EXAMPLE, true);
            setStatus("Đã nạp ví dụ Lua 5.1 tương thích OneCompiler.", "success");
        }, true);
    }

    // Cursor glow on the home hero, updated at most once per animation frame.
    const hero = document.querySelector("#view-home .hero");
    let canHover = false;
    try { canHover = window.matchMedia("(hover: hover) and (pointer: fine)").matches; } catch (_) {}
    if (hero && canHover) {
        let frame = 0;
        let x = 50;
        let y = 45;
        hero.addEventListener("pointerenter", () => hero.classList.add("has-cursor-glow"), { passive: true });
        hero.addEventListener("pointermove", (event) => {
            const rect = hero.getBoundingClientRect();
            if (!rect.width || !rect.height) return;
            x = Math.max(0, Math.min(100, ((event.clientX - rect.left) / rect.width) * 100));
            y = Math.max(0, Math.min(100, ((event.clientY - rect.top) / rect.height) * 100));
            if (frame) return;
            frame = requestAnimationFrame(() => {
                hero.style.setProperty("--cursor-x", `${x}%`);
                hero.style.setProperty("--cursor-y", `${y}%`);
                frame = 0;
            });
        }, { passive: true });
        hero.addEventListener("pointerleave", () => hero.classList.remove("has-cursor-glow"), { passive: true });
    }

    // Loading overlays are driven by the real obfuscation API request.
    const appOutputStage = $("app-output-stage");
    const demoOutputStage = $("demo-output-stage");
    let demoRequestActive = false;
    if (typeof window.fetch === "function") {
        const nativeFetch = window.fetch.bind(window);
        window.fetch = function (resource, config) {
            const requestUrl = typeof resource === "string" ? resource : (resource && resource.url) || "";
            if (!String(requestUrl).includes("/api/obfuscate")) return nativeFetch(resource, config);
            const isDemoRequest = demoRequestActive;
            const stage = isDemoRequest ? demoOutputStage : appOutputStage;
            const startedAt = performance.now();
            if (stage) stage.classList.add("is-loading");
            let result;
            try { result = nativeFetch(resource, config); }
            catch (error) {
                if (stage) stage.classList.remove("is-loading");
                throw error;
            }
            return Promise.resolve(result).finally(() => {
                const elapsed = performance.now() - startedAt;
                const minimum = isDemoRequest ? 2000 : 0;
                window.setTimeout(() => { if (stage) stage.classList.remove("is-loading"); }, Math.max(0, minimum - elapsed));
            });
        };
    }

    // A real API preview is started once after the demo section enters the viewport.
    const demoSection = $("demo");
    const demoSource = $("demo-source");
    const demoOutput = $("demo-output");
    const demoRun = $("demo-run");
    const demoState = $("demo-state");
    if (demoSection && demoSource && demoOutput && demoRun) {
        demoSource.tabIndex = 0;
        demoOutput.tabIndex = 0;
        demoSource.style.pointerEvents = "auto";
        demoOutput.style.pointerEvents = "auto";
        let demoStarted = false;
        let demoTimer = 0;
        let demoRunning = false;
        async function runDemo() {
            if (demoRunning || demoStarted) return;
            demoRunning = true;
            demoStarted = true;
            demoRun.disabled = true;
            const old = demoRun.innerHTML;
            demoRun.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.64 5.64l2.12 2.12M16.24 16.24l2.12 2.12M18.36 5.64l-2.12 2.12M7.76 16.24l2.12 2.12"/></svg><span>${window.TdevI18n?.getLanguage?.() === "en" ? "Running…" : "Đang chạy…"}</span>`;
            if (demoState) demoState.textContent = window.TdevI18n?.getLanguage?.() === "en" ? "Compiling the example…" : "Đang biên dịch ví dụ…";
            demoOutput.value = "";
            demoRequestActive = true;
            try {
                const response = await fetch("/api/obfuscate", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ source: demoSource.value })
                });
                const data = await response.json().catch(() => ({}));
                if (!response.ok || !data.obfuscated) throw new Error(data.error || `API trả về HTTP ${response.status}`);
                demoOutput.value = data.obfuscated;
                if (demoState) demoState.textContent = window.TdevI18n?.getLanguage?.() === "en" ? `Complete · ${(data.obfuscated.length / 1024).toFixed(1)} KB output` : `Hoàn tất · ${(data.obfuscated.length / 1024).toFixed(1)} KB output`;
            } catch (error) {
                demoStarted = false;
                demoOutput.value = "";
                if (demoState) demoState.textContent = window.TdevI18n?.getLanguage?.() === "en" ? "Preview is temporarily unavailable" : "Preview tạm thời không khả dụng";
                demoOutput.placeholder = String(error && error.message || error);
            } finally {
                demoRequestActive = false;
                demoRun.innerHTML = old;
                demoRun.disabled = true;
                demoRun.setAttribute("aria-disabled", "true");
                demoRunning = false;
            }
        }
        if ("IntersectionObserver" in window) {
            const observer = new IntersectionObserver((entries) => {
                if (entries.some((entry) => entry.isIntersecting)) {
                    observer.disconnect();
                    if (demoState) demoState.textContent = window.TdevI18n?.getLanguage?.() === "en" ? "Starting preview…" : "Đang khởi động preview…";
                    demoTimer = window.setTimeout(() => runDemo(), 2600);
                }
            }, { threshold: 0.24 });
            observer.observe(demoSection);
        } else {
            demoTimer = window.setTimeout(() => runDemo(), 3000);
        }
    }

})();
