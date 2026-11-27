(() => {
    "use strict";

    const STORAGE_KEY = "tdev-ui-language-v1";
    const dictionaries = {
        vi: {
            navFeatures: "Tính năng", navProcess: "Quy trình", footerFeatures: "Tính năng", footerProcess: "Quy trình", tosFooter: "© 2026 Tdev VM · ", startFree: "Bắt đầu miễn phí",
            heroEyebrow: "thodev.site", heroTitle: "Làm rối mã nguồn của bạn với",
            heroSub: "Trình obfuscator VM cho Lua 5.1 và Luau — biên dịch mã nguồn thành bytecode khó đọc, khó đảo ngược, xử lý nhanh ngay trên edge.",
            learnMore: "Tìm hiểu thêm", scrollExplore: "Cuộn để khám phá", livePreview: "XEM THỬ TRỰC TIẾP · TDEV VM",
            demoTitle: "Xem mã nguồn biến đổi ngay trên trang", demoSub: "Ví dụ Lua được gửi qua chính API obfuscator đang dùng. Output tạo ra là kết quả thật từ Tdev VM.",
            demoSourceMeta: "Hàm · Bảng · Vòng lặp · Hàm lồng", demoSourceLabel: "MÃ NGUỒN.LUA", demoOutputLabel: "MÃ ĐÃ LÀM RỐI.LUA", demoLangChip: "LUA / LUAU", demoVmOutput: "ĐẦU RA VM", autoPreview: "Auto preview", demoOutputPlaceholder: "Output sẽ xuất hiện tại đây sau khi Tdev VM chạy…",
            demoWaiting: "Đang chờ xem trước", featuresEyebrow: "Tính năng", featuresTitle: "Bảo mật mã nguồn chuẩn doanh nghiệp",
            featuresSub: "Tdev VM biến đổi mã Lua của bạn ở tầng máy ảo — không chỉ đổi tên biến hay xóa khoảng trắng.",
            featureVmTitle: "VM Obfuscation", featureVmText: "Mã nguồn được biên dịch thành bytecode chạy trên máy ảo riêng, che giấu toàn bộ logic thay vì chỉ đổi tên biến.",
            featureSyntaxTitle: "Lua 5.1 & Luau", featureSyntaxText: "Tương thích cú pháp Lua 5.1 và Luau (Roblox), xử lý chính xác các cấu trúc ngôn ngữ hiện đại.",
            featureLayersTitle: "Nhiều lớp che giấu", featureLayersText: "Nhiều lớp mã hóa kết hợp với xáo trộn bytecode và kiểm tra toàn vẹn.",
            featureSpeedTitle: "Xử lý nhanh gọn", featureSpeedText: "Biên dịch và tạo output trực tiếp qua API, không cần cài đặt phần mềm.",
            featureEditorTitle: "Editor tích hợp", featureEditorText: "Có nhiều công cụ hỗ trợ cho việc nhập mã nguồn",
            featureInstallTitle: "Không cần cài đặt", featureInstallText: "Chạy trực tiếp trên trình duyệt, dùng ngay trên mọi thiết bị mà không cần cấu hình.",
            processEyebrow: "Quy trình", processTitle: "Ba bước, mã nguồn được bảo vệ", processSub: "Toàn bộ diễn ra ngay trên trình duyệt — không cần cài đặt, không cần cấu hình.",
            stepOneTitle: "Dán mã nguồn", stepOneText: "Dán code Lua / Luau vào trình soạn thảo hoặc nạp ví dụ mẫu để thử nhanh.",
            stepTwoTitle: "Chạy Obfuscate", stepTwoText: "Tdev VM phân tích và biến đổi mã nguồn thành bytecode đã bảo vệ, nhiều lớp che giấu.",
            stepThreeTitle: "Copy hoặc tải xuống", stepThreeText: "Nhận output, copy vào clipboard hoặc tải file obfuscated.lua sử dụng.",
            ctaTitle: "Sẵn sàng bảo vệ dự án của bạn?", ctaSub: "Dán mã nguồn vào trình soạn thảo và nhận output đã obfuscate trong vài giây.",
            openObfuscator: "Mở App Obfuscator", footerAbout: "Nền tảng máy ảo làm rối mã Lua và Luau — giúp bảo vệ mã nguồn mà vẫn duy trì hiệu năng.",
            footerProduct: "Sản phẩm", footerObfuscator: "Công cụ làm rối mã", footerSupport: "Hỗ trợ", footerSupportLink: "Hỗ trợ cộng đồng", footerTerms: "Điều khoản sử dụng",
            backHome: "Về trang chủ", inputLabel: "MÃ NGUỒN (LUA / LUAU)", uploadTitle: "Nạp file Lua/Luau/TXT tối đa 100 MB", uploadFile: "Tải tệp", loadExample: "Nạp ví dụ",
            editorToolbar: "Công cụ trình soạn thảo", editorTools: "CÔNG CỤ SOẠN THẢO", copyInputTitle: "Sao chép toàn bộ input", copyAll: "Sao chép",
            undo: "Hoàn tác", redo: "Làm lại", clearInputTitle: "Xóa toàn bộ input", clear: "Xóa", saveProgressTitle: "Lưu tiến trình trên thiết bị này", saveProgress: "Lưu tiến trình",
            draftOff: "Lưu cục bộ đang tắt", inputPlaceholder: "Dán mã Lua / Luau của bạn vào đây...", searchPlaceholder: "Tìm kiếm...",
            searchPrevious: "Trước (Shift+Enter)", searchNext: "Sau (Enter)", searchClose: "Đóng (Esc)", obfuscate: "Làm rối mã",
            outputLabel: "MÃ ĐẦU RA (LUA ĐÃ LÀM RỐI)", copy: "Sao chép", download: "Tải xuống", vmProtectEncoding: "Mã hóa bảo vệ VM", onlineLuaTitle: "Chạy thử Lua trực tuyến",
            onlineLuaText: "OneCompiler · Dành cho print, phép tính và ví dụ Lua cơ bản", openRunner: "Mở trình chạy", languageSelect: "Chọn ngôn ngữ", largeUploadConfirm: "Tệp này khá lớn. Trình duyệt có thể cần thêm RAM để mở trong trình soạn thảo. Bạn vẫn muốn tiếp tục?", readingFile: "Đang đọc tệp…",
            autoPreviewTitle: "Preview tự động khi cuộn đến đây", clearModalTitle: "Xóa toàn bộ mã nguồn?",
            clearModalText: "Thao tác này sẽ làm trống Input. Bạn có thể dùng Undo để khôi phục nội dung vừa xóa.", cancel: "Hủy", delete: "Xóa",
            tosEyebrow: "ĐIỀU KHOẢN DỊCH VỤ · TDEV VM", tosTitle: "Điều khoản sử dụng",
            tosIntro: "Khi truy cập hoặc sử dụng Tdev VM, bạn đồng ý với các điều khoản ngắn gọn dưới đây. Nếu không đồng ý, vui lòng ngừng sử dụng dịch vụ.",
            tosOneTitle: "1. Quyền sở hữu mã nguồn", tosOneText: "Bạn phải sở hữu mã nguồn được gửi lên hoặc có quyền hợp pháp để chỉnh sửa và obfuscate mã đó. Không sử dụng dịch vụ để che giấu mã độc, hành vi lừa đảo, xâm nhập trái phép hoặc nội dung vi phạm quyền của người khác.",
            tosTwoTitle: "2. Trách nhiệm của người dùng", tosTwoA: "Bạn tự chịu trách nhiệm về nội dung input, output và cách phân phối script sau khi obfuscate.",
            tosTwoB: "Không dùng dịch vụ để né tránh kiểm duyệt, gian lận, đánh cắp dữ liệu hoặc gây hại cho hệ thống, trò chơi và người dùng khác.",
            tosTwoC: "Không gửi thông tin bí mật, mật khẩu, token hoặc khóa riêng vào mã nguồn nếu không cần thiết.",
            tosThreeTitle: "3. Giới hạn và tính ổn định", tosThreeText: "Tdev VM là công cụ hỗ trợ làm khó việc đọc và phân tích mã nguồn, không phải mã hóa tuyệt đối. Không có cam kết rằng mã đã obfuscate không thể bị phân tích, khôi phục hoặc rằng mọi cú pháp Lua/Luau đều được hỗ trợ hoàn toàn. Hãy kiểm thử output trong môi trường mục tiêu trước khi phát hành.",
            tosFourTitle: "4. Dữ liệu và lưu tiến trình", tosFourText: "Nếu bật Save progress, nội dung editor được lưu trên thiết bị/trình duyệt hiện tại bằng bộ nhớ cục bộ của trình duyệt. Tính năng này không đồng bộ theo IP hoặc giữa các thiết bị. Xóa dữ liệu trang web hoặc đổi trình duyệt có thể làm mất bản nháp đã lưu.",
            tosFiveTitle: "5. Quyền thay đổi dịch vụ", tosFiveText: "Tdev có thể cập nhật, giới hạn hoặc tạm ngừng một phần chức năng để bảo trì, bảo vệ hệ thống hoặc xử lý sự cố. Các giới hạn upload và xử lý có thể phụ thuộc vào nền tảng lưu trữ và cấu hình triển khai.",
            tosSixTitle: "6. Miễn trừ trách nhiệm", tosSixText: "Dịch vụ được cung cấp theo hiện trạng. Trong phạm vi pháp luật cho phép, Tdev không chịu trách nhiệm đối với mất dữ liệu, lỗi tương thích, thiệt hại phát sinh từ việc sử dụng output hoặc việc người dùng phân phối mã nguồn mà họ không có quyền sử dụng.",
            tosSevenTitle: "7. Liên hệ", tosSevenText: "Đối với câu hỏi về điều khoản hoặc hỗ trợ, bạn có thể liên hệ qua email:",
            tabSource: "Mã nguồn", tabOutput: "Mã đầu ra", tabHistory: "Lịch sử", tabTools: "Công cụ", tabSettings: "Cài đặt", toolsHeading: "Kịch bản hỗ trợ", toolsSub: "Sao chép nhanh các kịch bản hỗ trợ vào clipboard.", copyScript: "Sao chép kịch bản", settingsHeading: "Cài đặt", settingsSub: "Tuỳ chỉnh được lưu trên trình duyệt và giữ nguyên sau khi tải lại trang.", settingsDataHeading: "Dữ liệu", settingsDataSub: "Tuỳ chọn xử lý output và lịch sử.", settingAutoCopy: "Tự động sao chép Mã đầu ra khi làm rối thành công", settingAutoCopySub: "Tự động copy output vào clipboard và hiện thông báo sau khi xử lý thành công.", settingAutoDelete: "Tự động xóa lịch sử xử lí làm rối", settingAutoDeleteSub: "Xóa toàn bộ lịch sử đã lưu ngay khi một lượt obfuscate thành công.", settingStandardOutput: "Hiện đầu ra dạng chuẩn", settingStandardOutputSub: "Hiển thị output minify trên một dòng thay vì định dạng nhiều dòng dễ đọc.", historyHeading: "Lịch sử xử lý", historyClear: "Xóa lịch sử", historyEmpty: "Chưa có lượt obfuscate nào.", historySuccess: "Thành công", historyFailed: "Thất bại", historyInputSize: "Input", historyOutputSize: "Output", historyDuration: "Thời gian", historyTime: "Giờ Việt Nam", historyTimeZone: "UTC+7", toastClose: "Đóng thông báo",
            capabilityLabel: "Làm rối không giới hạn", workspaceCollapse: "Thu gọn thanh tab", workspaceExpand: "Mở rộng thanh tab", outputColorLabel: "Màu chữ output", outputColorDefault: "Mặc định", outputColorWhite: "Trắng", outputColorGreen: "Xanh lá", historyClearTitle: "Xóa lịch sử obfuscate?", historyClearText: "Toàn bộ lịch sử lưu trên thiết bị này sẽ bị xóa. Không thể hoàn tác thao tác này.", obfuscationSuccessNotice: "Obfuscate thành công.", obfuscationFailureNotice: "Obfuscate thất bại. Hãy kiểm tra lỗi và thử lại.",
            tosDate: "Cập nhật lần cuối: 26/11/2026 · Tdev VM", appFooter: "Tdev · Máy ảo trạng thái · thodev.site", tosBack: "Về trang chủ"
        },
        en: {
            navFeatures: "Features", navProcess: "Workflow", footerFeatures: "Features", footerProcess: "Workflow", tosFooter: "© 2026 Tdev VM · ", startFree: "Start for free",
            heroEyebrow: "thodev.site", heroTitle: "Obfuscate your source code with",
            heroSub: "A VM obfuscator for Lua 5.1 and Luau. Compile source code into hard-to-read bytecode that is more difficult to reverse engineer, with fast edge processing.",
            learnMore: "Learn more", scrollExplore: "Scroll to explore", livePreview: "LIVE PREVIEW · TDEV VM",
            demoTitle: "See your source code transform live", demoSub: "This Lua example is sent to the same obfuscator API used by the app. The output is generated by the real Tdev VM.",
            demoSourceMeta: "Functions · Tables · Loops · Closures", demoSourceLabel: "SOURCE.LUA", demoOutputLabel: "OBFUSCATED.LUA", demoLangChip: "LUA / LUAU", demoVmOutput: "VM OUTPUT", autoPreview: "Auto preview", demoOutputPlaceholder: "The output will appear here after Tdev VM runs…",
            demoWaiting: "Waiting for preview", featuresEyebrow: "Features", featuresTitle: "Enterprise-minded source protection",
            featuresSub: "Tdev VM transforms your Lua code at the virtual-machine level — not just by renaming variables or removing whitespace.",
            featureVmTitle: "VM Obfuscation", featureVmText: "Your source is compiled into bytecode and executed by a dedicated virtual machine, concealing program logic instead of merely renaming variables.",
            featureSyntaxTitle: "Lua 5.1 & Luau", featureSyntaxText: "Supports Lua 5.1 and Luau (Roblox) syntax, including many modern language constructs.",
            featureLayersTitle: "Multiple protection layers", featureLayersText: "Multiple encryption layers work together with bytecode permutation and integrity checks.",
            featureSpeedTitle: "Fast processing", featureSpeedText: "Compile and generate output through the API without installing software.",
            featureEditorTitle: "Built-in editor", featureEditorText: "Multiple tools are available to help you enter and edit source code.",
            featureInstallTitle: "No installation required", featureInstallText: "Runs directly in your browser and works across devices without setup.",
            processEyebrow: "Workflow", processTitle: "Three steps to protect your source", processSub: "Everything runs in your browser — no installation or configuration required.",
            stepOneTitle: "Paste your source", stepOneText: "Paste Lua / Luau code into the editor or load the example to try it quickly.",
            stepTwoTitle: "Run obfuscation", stepTwoText: "Tdev VM analyzes and transforms your source into protected bytecode with multiple layers.",
            stepThreeTitle: "Copy or download", stepThreeText: "Get the output, copy it to your clipboard, or download the obfuscated.lua file.",
            ctaTitle: "Ready to protect your project?", ctaSub: "Paste your source into the editor and get obfuscated output in a few seconds.",
            openObfuscator: "Open Obfuscator", footerAbout: "A VM obfuscator for Lua & Luau — protect source code while preserving performance.",
            footerProduct: "Product", footerObfuscator: "Obfuscator", footerSupport: "Support", footerSupportLink: "Community support", footerTerms: "Terms of service",
            backHome: "Back to home", inputLabel: "INPUT (LUA / LUAU SOURCE)", uploadTitle: "Upload Lua/Luau/TXT files up to 100 MB", uploadFile: "Upload file", loadExample: "Load example",
            editorToolbar: "Editor tools", editorTools: "EDITOR TOOLS", copyInputTitle: "Copy all input", copyAll: "Copy all",
            undo: "Undo", redo: "Redo", clearInputTitle: "Clear all input", clear: "Clear", saveProgressTitle: "Save progress on this device", saveProgress: "Save progress",
            draftOff: "Local saving is off", inputPlaceholder: "Paste your Lua / Luau code here...", searchPlaceholder: "Search...",
            searchPrevious: "Previous (Shift+Enter)", searchNext: "Next (Enter)", searchClose: "Close (Esc)", obfuscate: "Obfuscate",
            outputLabel: "OUTPUT (OBFUSCATED LUA)", copy: "Copy", download: "Download", vmProtectEncoding: "VM protection encoding", onlineLuaTitle: "Run Lua online",
            onlineLuaText: "OneCompiler · For print, calculations, and basic Lua examples", openRunner: "Open runner", languageSelect: "Select language", largeUploadConfirm: "This file is large. Your browser may need more memory to open it in the editor. Do you want to continue?", readingFile: "Reading file…",
            autoPreviewTitle: "Preview starts automatically when you scroll here", clearModalTitle: "Clear all source code?",
            clearModalText: "This will empty the Input editor. You can use Undo to restore the content you just cleared.", cancel: "Cancel", delete: "Delete",
            tosEyebrow: "TERMS OF SERVICE · TDEV VM", tosTitle: "Terms of Service",
            tosIntro: "By accessing or using Tdev VM, you agree to the terms below. If you do not agree, please stop using the service.",
            tosOneTitle: "1. Source code ownership", tosOneText: "You must own the submitted source code or have legal permission to modify and obfuscate it. Do not use this service to conceal malware, fraud, unauthorized access, or content that violates another party's rights.",
            tosTwoTitle: "2. User responsibilities", tosTwoA: "You are responsible for the input, output, and distribution of scripts after obfuscation.",
            tosTwoB: "Do not use the service to evade moderation, cheat, steal data, or harm systems, games, or other users.",
            tosTwoC: "Do not include confidential information, passwords, tokens, or private keys in source code unless necessary.",
            tosThreeTitle: "3. Limits and reliability", tosThreeText: "Tdev VM makes source code harder to read and analyze; it is not absolute encryption. We do not guarantee that obfuscated code cannot be analyzed or recovered, or that every Lua/Luau syntax feature is fully supported. Test output in its target environment before release.",
            tosFourTitle: "4. Data and saved progress", tosFourText: "When Save progress is enabled, editor content is stored locally in the current browser/device. It is not synchronized by IP address or across devices. Clearing site data or changing browsers may remove saved drafts.",
            tosFiveTitle: "5. Service changes", tosFiveText: "Tdev may update, limit, or temporarily suspend features for maintenance, system protection, or troubleshooting. Upload and processing limits may depend on the hosting platform and deployment configuration.",
            tosSixTitle: "6. Disclaimer", tosSixText: "The service is provided as is. To the extent permitted by law, Tdev is not responsible for data loss, compatibility issues, damages arising from use of the output, or distribution of source code that the user is not authorized to use.",
            tosSevenTitle: "7. Contact", tosSevenText: "For questions about these terms or support, you can contact us by email:",
            tabSource: "Source code", tabOutput: "Output", tabHistory: "History", tabTools: "Tools", tabSettings: "Settings", toolsHeading: "Support scripts", toolsSub: "Copy the support scripts to your clipboard.", copyScript: "Copy script", settingsHeading: "Settings", settingsSub: "Preferences are saved in this browser and kept after reload.", settingsDataHeading: "Data", settingsDataSub: "Output and history preferences.", settingAutoCopy: "Automatically copy output after successful obfuscation", settingAutoCopySub: "Copy the output to the clipboard and show a notification after a successful run.", settingAutoDelete: "Automatically clear obfuscation history", settingAutoDeleteSub: "Clear all saved history immediately after a successful obfuscation.", settingStandardOutput: "Show standard output format", settingStandardOutputSub: "Display minified output on one line instead of a multi-line readable layout.", historyHeading: "Processing history", historyClear: "Clear history", historyEmpty: "No obfuscation runs yet.", historySuccess: "Completed", historyFailed: "Failed", historyInputSize: "Input", historyOutputSize: "Output", historyDuration: "Duration", historyTime: "Vietnam time", historyTimeZone: "UTC+7", toastClose: "Dismiss notification",
            capabilityLabel: "Unlimited obfuscation", workspaceCollapse: "Collapse tab sidebar", workspaceExpand: "Expand tab sidebar", outputColorLabel: "Output text color", outputColorDefault: "Default", outputColorWhite: "White", outputColorGreen: "Green", historyClearTitle: "Clear obfuscation history?", historyClearText: "All history stored on this device will be deleted. This action cannot be undone.", obfuscationSuccessNotice: "Obfuscation completed successfully.", obfuscationFailureNotice: "Obfuscation failed. Check the error and try again.",
            tosDate: "Last updated: November 26, 2026 · Tdev VM", appFooter: "Tdev · Stateful VM · thodev.site", tosBack: "Back to home"
        }
    };

    const dynamicText = {
        "Sẵn sàng.": "Ready.",
        "Đã xóa toàn bộ input.": "All input has been cleared.",
        "Đã xóa toàn bộ input. Có thể nhấn Undo để khôi phục.": "All input has been cleared. Press Undo to restore it.",
        "Input đang trống.": "The input is empty.",
        "Đã sao chép toàn bộ input.": "All input has been copied.",
        "Chỉ hỗ trợ file .lua, .luau hoặc .txt.": "Only .lua, .luau, and .txt files are supported.",
        "File vượt giới hạn upload 100 MB.": "The file exceeds the 100 MB upload limit.",
        "Chưa có output để copy.": "There is no output to copy yet.",
        "Đã copy output: header riêng, code minify một dòng.": "Output copied: separate header and single-line minified code.",
        "Không thể copy tự động. Hãy chọn output rồi nhấn Ctrl+C.": "Automatic copying failed. Select the output and press Ctrl+C.",
        "Trình duyệt không cấp quyền clipboard.": "The browser did not grant clipboard access.",
        "Lưu cục bộ đang bật": "Local saving is on",
        "Không thể đọc file. File có thể quá lớn hoặc trình duyệt hết bộ nhớ.": "The file could not be read. It may be too large or the browser may be out of memory.",
        "Không đủ dung lượng lưu nháp": "Not enough storage space for the draft",
        "Đã lưu trên thiết bị": "Saved on this device",
        "Có thay đổi chưa lưu": "Unsaved changes",
        "Đang lưu…": "Saving…",
        "Lưu cục bộ đang tắt": "Local saving is off",
        "Đã khôi phục bản nháp": "Draft restored",
        "Đã khôi phục input được lưu trên thiết bị này.": "Restored the input saved on this device.",
        "Không thể khôi phục bản nháp": "Could not restore the draft",
        "Đang biên dịch ví dụ…": "Compiling the example…",
        "Đang khởi động preview…": "Starting preview…",
        "Preview tạm thời không khả dụng": "Preview is temporarily unavailable",
        "Compiler hiện xử lý tối đa 5 MiB source mỗi lần.": "The compiler currently processes source files up to 5 MiB per request.",
        "Lưu tiến trình đang bật…": "Save progress is being enabled…",
        "Copied": "Đã sao chép",
        "Copied!": "Đã sao chép!",
        "Đã sao chép": "Copied",
        "Đã sao chép!": "Copied!"
    };
    const dynamicReverse = Object.fromEntries(Object.entries(dynamicText).map(([vi, en]) => [en, vi]));
    let language = "vi";

    function currentDictionary() { return dictionaries[language] || dictionaries.vi; }
    function preserveWhitespace(oldText, newText) {
        const prefix = (oldText.match(/^\s*/) || [""])[0];
        const suffix = (oldText.match(/\s*$/) || [""])[0];
        return prefix + newText + suffix;
    }
    function translateDynamic(text) {
        const key = String(text || "").trim();
        if (!key) return text;
        const mapped = language === "en" ? dynamicText[key] : dynamicReverse[key];
        if (mapped) return preserveWhitespace(text, mapped);
        if (language === "en") {
            let m = key.match(/^Đã nạp (.+) \(([^)]+)\)\.(.*)$/);
            if (m) {
                const suffix = m[3].replace(/ Compiler hiện xử lý tối đa (.+) mỗi lần\./, " The compiler currently processes up to $1 per request.");
                return preserveWhitespace(text, `Loaded ${m[1]} (${m[2]}).${suffix}`);
            }
            m = key.match(/^Source vượt giới hạn xử lý (.+) của Tdev VM (.+)\.(.*)$/);
            if (m) return preserveWhitespace(text, `Source exceeds the ${m[1]} processing limit of Tdev VM ${m[2]}.${m[3]}`);
            m = key.match(/^Compiler hiện xử lý tối đa (.+) mỗi lần\.$/);
            if (m) return preserveWhitespace(text, `The compiler currently processes up to ${m[1]} per request.`);
            m = key.match(/^Hoàn tất · (.+) KB output$/);
            if (m) return preserveWhitespace(text, `Complete · ${m[1]} KB output`);
            m = key.match(/^API trả về HTTP (\d+)$/);
            if (m) return preserveWhitespace(text, `API returned HTTP ${m[1]}`);
        } else {
            let m = key.match(/^Loaded (.+) \(([^)]+)\)\.(.*)$/);
            if (m) {
                const suffix = m[3].replace(/ The compiler currently processes up to (.+) per request\./, " Compiler hiện xử lý tối đa $1 mỗi lần.");
                return preserveWhitespace(text, `Đã nạp ${m[1]} (${m[2]}).${suffix}`);
            }
            m = key.match(/^Source exceeds the (.+) processing limit of Tdev VM (.+)\.(.*)$/);
            if (m) return preserveWhitespace(text, `Source vượt giới hạn xử lý ${m[1]} của Tdev VM ${m[2]}.${m[3]}`);
            m = key.match(/^The compiler currently processes up to (.+) per request\.$/);
            if (m) return preserveWhitespace(text, `Compiler hiện xử lý tối đa ${m[1]} mỗi lần.`);
            m = key.match(/^Complete · (.+) KB output$/);
            if (m) return preserveWhitespace(text, `Hoàn tất · ${m[1]} KB output`);
            m = key.match(/^API returned HTTP (\d+)$/);
            if (m) return preserveWhitespace(text, `API trả về HTTP ${m[1]}`);
        }
        return text;
    }
    function applyStaticTranslations() {
        const dict = currentDictionary();
        document.querySelectorAll("[data-i18n]").forEach((element) => {
            const key = element.getAttribute("data-i18n");
            if (Object.prototype.hasOwnProperty.call(dict, key)) element.textContent = dict[key];
        });
        document.querySelectorAll("[data-i18n-attr]").forEach((element) => {
            const pairs = element.getAttribute("data-i18n-attr").split(/\s+/);
            pairs.forEach((pair) => {
                const split = pair.indexOf(":");
                if (split < 1) return;
                const attr = pair.slice(0, split);
                const key = pair.slice(split + 1);
                if (Object.prototype.hasOwnProperty.call(dict, key)) element.setAttribute(attr, dict[key]);
            });
        });
        document.querySelectorAll("[data-i18n-auto]").forEach((root) => translateAutoRoot(root));
    }
    function translateAutoRoot(root) {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        const nodes = [];
        while (walker.nextNode()) nodes.push(walker.currentNode);
        for (const node of nodes) {
            const translated = translateDynamic(node.nodeValue);
            if (translated !== node.nodeValue) node.nodeValue = translated;
        }
    }
    function updateControls() {
        document.querySelectorAll(".language-current").forEach((el) => { el.textContent = language.toUpperCase(); });
        document.querySelectorAll("[data-set-language]").forEach((el) => {
            const active = el.getAttribute("data-set-language") === language;
            el.classList.toggle("is-active", active);
            el.setAttribute("aria-checked", active ? "true" : "false");
        });
        document.documentElement.lang = language;
    }
    function closeMenus() {
        document.querySelectorAll(".language-control").forEach((control) => {
            const trigger = control.querySelector(".language-trigger");
            const menu = control.querySelector(".language-menu");
            if (trigger) trigger.setAttribute("aria-expanded", "false");
            if (menu) menu.hidden = true;
        });
    }
    function setLanguage(next, persist = true) {
        if (!Object.prototype.hasOwnProperty.call(dictionaries, next)) return;
        language = next;
        if (persist) {
            try { localStorage.setItem(STORAGE_KEY, language); } catch (_) {}
        }
        applyStaticTranslations();
        updateControls();
        closeMenus();
        window.dispatchEvent(new CustomEvent("tdev-language-change", { detail: { language } }));
    }

    document.querySelectorAll("[data-language-control], [data-language-control-app]").forEach((control) => {
        const trigger = control.querySelector(".language-trigger");
        const menu = control.querySelector(".language-menu");
        if (!trigger || !menu) return;
        trigger.addEventListener("click", (event) => {
            event.stopPropagation();
            const open = trigger.getAttribute("aria-expanded") === "true";
            closeMenus();
            trigger.setAttribute("aria-expanded", open ? "false" : "true");
            menu.hidden = open;
        });
        menu.addEventListener("click", (event) => {
            const option = event.target.closest("[data-set-language]");
            if (option) setLanguage(option.getAttribute("data-set-language"));
        });
    });
    document.addEventListener("click", (event) => {
        if (!event.target.closest(".language-control")) closeMenus();
    });
    document.addEventListener("keydown", (event) => { if (event.key === "Escape") closeMenus(); });

    try {
        const stored = localStorage.getItem(STORAGE_KEY);
        if (stored === "vi" || stored === "en") language = stored;
    } catch (_) {}
    applyStaticTranslations();
    updateControls();

    const observer = new MutationObserver((mutations) => {
        if (!mutations.length) return;
        document.querySelectorAll("[data-i18n-auto]").forEach((root) => translateAutoRoot(root));
    });
    document.querySelectorAll("[data-i18n-auto]").forEach((root) => observer.observe(root, { childList: true, characterData: true, subtree: true }));

    window.TdevI18n = {
        t(key) { return currentDictionary()[key] || dictionaries.vi[key] || key; },
        getLanguage() { return language; },
        setLanguage,
        translateDynamic
    };
})();
