(() => {
    "use strict";

    const input = document.getElementById("lua-input");
    const output = document.getElementById("lua-output");
    const uploadButton = document.getElementById("upload-file");
    const fileInput = document.getElementById("lua-file-input");
    const copyButton = document.getElementById("copy-button");
    const status = document.getElementById("status");

    const marker = "-- Obfuscator by tdev v1.5 [thodev.site]";
    const originalCopyText = copyButton ? copyButton.textContent : "Copy";

    if (!input || !output) return;

    function setStatus(message, kind = "") {
        if (!status) return;

        status.textContent = message;
        status.classList.toggle("error", kind === "error");
        status.classList.toggle("success", kind === "success");
    }

    function prepareOutputForCopy(value) {
        let text = String(value ?? "");

        text = text.replace(/^\uFEFF/, "").trim();

        if (text.startsWith(marker)) {
            text = text.slice(marker.length);
        }

        text = text
            .replace(/^[\s\uFEFF]+/, "")
            .replace(/\r\n?/g, "\n")
            .replace(/[\n\u2028\u2029]+/g, " ")
            .replace(/[ \t\f\v]+/g, " ")
            .trim();

        if (!text) return "";

        return marker + "\n" + text;
    }

    async function writeClipboard(text) {
        if (window.isSecureContext && navigator.clipboard && navigator.clipboard.writeText) {
            try {
                await navigator.clipboard.writeText(text);
                return true;
            } catch (error) {
            }
        }

        const fallback = document.createElement("textarea");
        fallback.value = text;
        fallback.setAttribute("readonly", "");
        fallback.style.position = "fixed";
        fallback.style.top = "0";
        fallback.style.left = "-9999px";
        fallback.style.width = "1px";
        fallback.style.height = "1px";
        fallback.style.opacity = "0";

        document.body.appendChild(fallback);

        fallback.focus();
        fallback.select();
        fallback.setSelectionRange(0, fallback.value.length);

        let copied = false;

        try {
            copied = document.execCommand("copy");
        } catch (error) {
            copied = false;
        }

        fallback.remove();

        return copied;
    }

    if (uploadButton && fileInput) {
        uploadButton.addEventListener("click", () => {
            fileInput.click();
        });

        fileInput.addEventListener("change", async () => {
            const file = fileInput.files && fileInput.files[0];

            if (!file) return;

            const extension = file.name.split(".").pop().toLowerCase();

            if (!["lua", "luau", "txt"].includes(extension)) {
                setStatus("Chỉ hỗ trợ file .lua, .luau hoặc .txt.", "error");
                fileInput.value = "";
                return;
            }

            if (file.size > 5 * 1024 * 1024) {
                setStatus("File vượt giới hạn 5 MB.", "error");
                fileInput.value = "";
                return;
            }

            try {
                const content = await file.text();

                input.value = content;
                input.dispatchEvent(new Event("input", {
                    bubbles: true
                }));

                input.focus();
                input.setSelectionRange(0, 0);
                input.scrollTop = 0;
                input.scrollLeft = 0;

                setStatus(
                    `Đã nạp ${file.name} (${file.size.toLocaleString("en-US")} Bytes).`,
                    "success"
                );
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

            const copyText = prepareOutputForCopy(output.value);

            if (!copyText) {
                setStatus("Chưa có output để copy.", "error");
                return;
            }

            copyButton.disabled = true;

            try {
                const copied = await writeClipboard(copyText);

                if (!copied) {
                    throw new Error("Clipboard unavailable");
                }

                copyButton.textContent = "✓ Đã copy";
                copyButton.classList.add("copied");

                setStatus(
                    "Đã copy thành công: header riêng, code minify một dòng.",
                    "success"
                );
            } catch (error) {
                setStatus(
                    "Không thể copy tự động. Hãy chọn Output rồi nhấn Ctrl+C.",
                    "error"
                );
            } finally {
                copyButton.disabled = false;

                window.setTimeout(() => {
                    copyButton.textContent = originalCopyText;
                    copyButton.classList.remove("copied");
                }, 1800);
            }
        }, true);
    }

    const hero = document.querySelector("#view-home .hero");

    let canHover = false;

    try {
        canHover = window.matchMedia(
            "(hover: hover) and (pointer: fine)"
        ).matches;
    } catch (error) {
        canHover = false;
    }

    if (hero && canHover) {
        let frame = 0;
        let nextX = 50;
        let nextY = 45;

        hero.addEventListener("pointerenter", () => {
            hero.classList.add("has-cursor-glow");
        }, {
            passive: true
        });

        hero.addEventListener("pointermove", event => {
            const rect = hero.getBoundingClientRect();

            if (!rect.width || !rect.height) return;

            nextX = Math.max(
                0,
                Math.min(100, ((event.clientX - rect.left) / rect.width) * 100)
            );

            nextY = Math.max(
                0,
                Math.min(100, ((event.clientY - rect.top) / rect.height) * 100)
            );

            if (frame) return;

            frame = window.requestAnimationFrame(() => {
                hero.style.setProperty("--cursor-x", `${nextX}%`);
                hero.style.setProperty("--cursor-y", `${nextY}%`);
                frame = 0;
            });
        }, {
            passive: true
        });

        hero.addEventListener("pointerleave", () => {
            hero.classList.remove("has-cursor-glow");
        }, {
            passive: true
        });
    }
})();
