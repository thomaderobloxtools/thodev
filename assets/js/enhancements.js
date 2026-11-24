(() => {
    "use strict";

    const input = document.getElementById("lua-input");
    const output = document.getElementById("lua-output");
    const uploadButton = document.getElementById("upload-file");
    const fileInput = document.getElementById("lua-file-input");
    const copyButton = document.getElementById("copy-button");
    const status = document.getElementById("status");
    const marker = "-- Obfuscator by tdev v1.5 [thodev.site]";

    if (!input || !output) return;

    function setStatus(message, kind = "") {
        if (!status) return;
        status.textContent = message;
        status.classList.toggle("error", kind === "error");
        status.classList.toggle("success", kind === "success");
    }

    if (uploadButton && fileInput) {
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

            if (file.size > 5 * 1024 * 1024) {
                setStatus("File vượt giới hạn 5 MB.", "error");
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
                setStatus(`Đã nạp ${file.name} (${file.size.toLocaleString("en-US")} Bytes).`, "success");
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

            const body = source.startsWith(marker) ? source.slice(marker.length).trim() : source.trim();
            const copyText = marker + "\n" + body.replace(/\r?\n/g, " ");
            let copied = false;

            try {
                if (!navigator.clipboard || !navigator.clipboard.writeText) {
                    throw new Error("Clipboard API unavailable");
                }

                await navigator.clipboard.writeText(copyText);
                copied = true;
            } catch (error) {
                const fallback = document.createElement("textarea");
                fallback.value = copyText;
                fallback.setAttribute("readonly", "");
                fallback.style.position = "fixed";
                fallback.style.left = "-9999px";
                document.body.appendChild(fallback);
                fallback.select();

                try {
                    copied = document.execCommand("copy");
                } catch (copyError) {
                    copied = false;
                }

                fallback.remove();
            }

            if (copied) {
                copyButton.textContent = "✓ Đã copy";
                copyButton.classList.add("copied");
                setStatus("Đã sao chép output.", "success");
            } else {
                setStatus("Trình duyệt từ chối quyền sao chép. Hãy chọn output và nhấn Ctrl+C.", "error");
            }

            window.setTimeout(() => {
                copyButton.textContent = "Copy";
                copyButton.classList.remove("copied");
            }, 1800);
        }, true);
    }

    const hero = document.querySelector("#view-home .hero");
    const canHover = window.matchMedia && window.matchMedia("(hover: hover) and (pointer: fine)").matches;

    if (hero && canHover) {
        let frame = 0;
        let nextX = 50;
        let nextY = 45;

        hero.addEventListener("pointerenter", () => {
            hero.classList.add("has-cursor-glow");
        }, { passive: true });

        hero.addEventListener("pointermove", event => {
            const rect = hero.getBoundingClientRect();

            if (!rect.width || !rect.height) return;

            nextX = Math.max(0, Math.min(100, ((event.clientX - rect.left) / rect.width) * 100));
            nextY = Math.max(0, Math.min(100, ((event.clientY - rect.top) / rect.height) * 100));

            if (frame) return;

            frame = window.requestAnimationFrame(() => {
                hero.style.setProperty("--cursor-x", `${nextX}%`);
                hero.style.setProperty("--cursor-y", `${nextY}%`);
                frame = 0;
            });
        }, { passive: true });

        hero.addEventListener("pointerleave", () => {
            hero.classList.remove("has-cursor-glow");
        }, { passive: true });
    }
})();
