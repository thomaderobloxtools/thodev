(() => {
    "use strict";

    const input = document.getElementById("lua-input");
    const output = document.getElementById("lua-output");
    const highlight = document.getElementById("syntax-highlight");
    const lineNumbers = document.getElementById("line-numbers");
    const editor = input ? input.closest(".input-editor") : null;
    const uploadButton = document.getElementById("upload-file");
    const fileInput = document.getElementById("lua-file-input");
    const copyButton = document.getElementById("copy-button");
    const status = document.getElementById("status");
    const marker = "-- Obfuscator by tdev v1.5 [thodev.site]";
    const maxHighlightChars = 60000;

    if (!input || !output) return;

    function setStatus(message, kind = "") {
        if (!status) return;
        status.textContent = message;
        status.classList.toggle("error", kind === "error");
        status.classList.toggle("success", kind === "success");
    }

    function escapeHtml(value) {
        return value.replace(/[&<>"']/g, character => ({
            "&": "&amp;",
            "<": "&lt;",
            ">": "&gt;",
            '"': "&quot;",
            "'": "&#39;"
        })[character]);
    }

    const keywords = new Set([
        "and", "break", "continue", "do", "else", "elseif", "end",
        "false", "for", "function", "if", "in", "local", "nil",
        "not", "or", "repeat", "return", "then", "true", "until", "while"
    ]);

    const builtins = new Set([
        "assert", "collectgarbage", "coroutine", "debug", "dofile", "error",
        "getmetatable", "ipairs", "load", "loadfile", "loadstring", "math",
        "next", "pairs", "pcall", "rawequal", "rawget", "rawset", "select",
        "setmetatable", "string", "table", "tonumber", "tostring", "type",
        "unpack", "warn", "xpcall", "game", "workspace", "script", "task",
        "Instance", "Vector2", "Vector3", "Color3", "CFrame", "UDim", "UDim2",
        "Enum", "TweenInfo", "Players", "RunService"
    ]);

    function readLongBracketStart(source, start) {
        if (source[start] !== "[") return null;
        let cursor = start + 1;
        while (source[cursor] === "=") cursor++;
        return source[cursor] === "[" ? { equals: source.slice(start + 1, cursor), end: cursor + 1 } : null;
    }

    function highlightLua(source) {
        const pieces = [];
        let index = 0;

        function add(type, raw) {
            const escaped = escapeHtml(raw);
            pieces.push(type ? `<span class="lua-${type}">${escaped}</span>` : escaped);
        }

        while (index < source.length) {
            const current = source[index];

            if (current === "-" && source[index + 1] === "-") {
                const longStart = readLongBracketStart(source, index + 2);
                if (longStart) {
                    const close = "]" + longStart.equals + "]";
                    const bodyStart = longStart.end;
                    const closeAt = source.indexOf(close, bodyStart);
                    const end = closeAt < 0 ? source.length : closeAt + close.length;
                    add("comment", source.slice(index, end));
                    index = end;
                } else {
                    let end = source.indexOf("\n", index);
                    if (end < 0) end = source.length;
                    add("comment", source.slice(index, end));
                    index = end;
                }
                continue;
            }

            if (current === "'" || current === '"') {
                const quote = current;
                let end = index + 1;
                while (end < source.length) {
                    if (source[end] === "\\") {
                        end += 2;
                        continue;
                    }
                    if (source[end] === quote) {
                        end++;
                        break;
                    }
                    end++;
                }
                end = Math.min(end, source.length);
                add("string", source.slice(index, end));
                index = end;
                continue;
            }

            if (current === "[") {
                const longStart = readLongBracketStart(source, index);
                if (longStart) {
                    const close = "]" + longStart.equals + "]";
                    const bodyStart = longStart.end;
                    const closeAt = source.indexOf(close, bodyStart);
                    const end = closeAt < 0 ? source.length : closeAt + close.length;
                    add("string", source.slice(index, end));
                    index = end;
                    continue;
                }
            }

            if (/[A-Za-z_]/.test(current)) {
                let end = index + 1;
                while (end < source.length && /[A-Za-z0-9_]/.test(source[end])) end++;
                const word = source.slice(index, end);
                let type = "identifier";

                if (keywords.has(word)) {
                    type = "keyword";
                } else if (builtins.has(word)) {
                    type = "builtin";
                } else {
                    let next = end;
                    while (next < source.length && /\s/.test(source[next])) next++;
                    if (source[next] === "(") type = "function";
                }

                add(type, word);
                index = end;
                continue;
            }

            if (/[0-9]/.test(current)) {
                let end = index + 1;
                while (end < source.length && /[A-Za-z0-9_.]/.test(source[end])) end++;
                add("number", source.slice(index, end));
                index = end;
                continue;
            }

            if (/[+\-*\/%^#=<>~|&:;,{}.()[\]!]/.test(current)) {
                let end = index + 1;
                while (end < source.length && end - index < 3 && /[=<>~|&.]/.test(source[end])) end++;
                add("operator", source.slice(index, end));
                index = end;
                continue;
            }

            add("", current);
            index++;
        }

        highlight.innerHTML = pieces.join("") + (source.endsWith("\n") ? " " : "");
    }

    function syncEditorScroll() {
        if (!highlight || !input) return;
        highlight.style.transform = `translate3d(${-input.scrollLeft}px, ${-input.scrollTop}px, 0)`;
        if (lineNumbers) lineNumbers.scrollTop = input.scrollTop;
    }

    function updateEditor() {
        if (!editor || !highlight) return;

        const value = input.value;
        const isLarge = value.length > maxHighlightChars;
        editor.classList.toggle("is-plain", isLarge);

        if (isLarge) {
            highlight.textContent = "";
            if (lineNumbers) lineNumbers.textContent = "";
        } else {
            highlightLua(value);
            if (lineNumbers) {
                const count = Math.max(1, value.split("\n").length);
                lineNumbers.textContent = Array.from({ length: count }, (_, i) => i + 1).join("\n");
            }
        }

        syncEditorScroll();
    }

    input.addEventListener("input", updateEditor);
    input.addEventListener("scroll", syncEditorScroll, { passive: true });
    updateEditor();

    if (uploadButton && fileInput) {
        uploadButton.addEventListener("click", () => fileInput.click());

        fileInput.addEventListener("change", async () => {
            const file = fileInput.files && fileInput.files[0];
            if (!file) return;

            if (file.size > 5 * 1024 * 1024) {
                setStatus("File vượt giới hạn 5 MB.", "error");
                fileInput.value = "";
                return;
            }

            const extension = file.name.split(".").pop().toLowerCase();
            if (!["lua", "luau", "txt"].includes(extension)) {
                setStatus("Chỉ hỗ trợ file .lua, .luau hoặc .txt.", "error");
                fileInput.value = "";
                return;
            }

            try {
                const content = await file.text();
                input.value = content;
                input.dispatchEvent(new Event("input", { bubbles: true }));
                input.focus();
                input.setSelectionRange(0, 0);
                input.scrollTop = 0;
                input.scrollLeft = 0;
                syncEditorScroll();
                setStatus(`Đã nạp ${file.name} (${new TextEncoder().encode(content).length.toLocaleString("en-US")} Bytes).`, "success");
            } catch (error) {
                setStatus("Không thể đọc file đã chọn.", "error");
            } finally {
                fileInput.value = "";
            }
        });
    }

    if (copyButton) {
        copyButton.addEventListener("click", async event => {
            event.preventDefault();
            event.stopImmediatePropagation();

            const source = output.value;
            if (!source.trim()) {
                setStatus("Chưa có output để copy.", "error");
                return;
            }

            const firstLine = source.split(/\r?\n/, 1)[0];
            const copyText = firstLine === marker ? source : marker + "\n" + source;

            try {
                await navigator.clipboard.writeText(copyText);
                copyButton.textContent = "✓ Đã copy";
                copyButton.classList.add("copied");
                setStatus("Đã copy nguyên văn output, giữ nguyên xuống dòng.", "success");
            } catch (error) {
                const fallback = document.createElement("textarea");
                fallback.value = copyText;
                fallback.setAttribute("readonly", "");
                fallback.style.position = "fixed";
                fallback.style.left = "-9999px";
                document.body.appendChild(fallback);
                fallback.select();

                let copied = false;
                try {
                    copied = document.execCommand("copy");
                } catch (copyError) {
                    copied = false;
                }
                fallback.remove();

                if (copied) {
                    copyButton.textContent = "Đã copy";
                    copyButton.classList.add("copied");
                    setStatus("Đã copy nguyên văn output, giữ nguyên xuống dòng.", "success");
                } else {
                    setStatus("Trình duyệt từ chối quyền copy. Hãy chọn output và nhấn Ctrl+C.", "error");
                }
            }

            window.setTimeout(() => {
                copyButton.textContent = "Copy";
                copyButton.classList.remove("copied");
            }, 1800);
        }, true);
    }

    const pointerGlow = document.getElementById("pointer-glow");
    const hero = document.querySelector("#view-home .hero");

    if (pointerGlow && hero && window.matchMedia("(hover: hover) and (pointer: fine)").matches) {
        let frame = 0;
        let pointerX = 0;
        let pointerY = 0;
        const glowSize = 380;

        hero.addEventListener("pointerenter", () => {
            pointerGlow.classList.add("is-visible");
        }, { passive: true });

        hero.addEventListener("pointermove", event => {
            pointerX = event.clientX - glowSize / 2;
            pointerY = event.clientY - glowSize / 2;
            if (frame) return;
            frame = window.requestAnimationFrame(() => {
                pointerGlow.style.transform = `translate3d(${pointerX}px, ${pointerY}px, 0)`;
                frame = 0;
            });
        }, { passive: true });

        hero.addEventListener("pointerleave", () => {
            pointerGlow.classList.remove("is-visible");
        }, { passive: true });
    }
})();
