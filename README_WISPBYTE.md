# Thodev Bot 1.9 — Obfuscator 1.4.0 / Wispbyte

Bot Discord chạy độc lập bằng Node.js. Tệp `index.html` vẫn được giữ nguyên trong repo và không được dùng làm trang web hay entry point trên Wispbyte.

## Yêu cầu

- Node.js 22 trở lên (ưu tiên bản LTS mới nhất Wispbyte đang cung cấp)
- Wispbyte server chọn runtime Node.js
- Discord Bot Token và Application ID

## Tệp chính

- `index.js`: khởi động bot, đồng bộ slash commands và nhận lệnh
- `obfuscate-worker.js`: chạy tác vụ obfuscate trong worker thread
- `bot-runtime-policy.js`: chia nhóm tác vụ theo dung lượng, cấp giới hạn heap và tạo tên output
- `tos-store.js`: lưu và thu hồi trạng thái chấp thuận điều khoản
- `obfuscator.js`: Fast Native scope-aware rename và Full VM interpreter cho `/obfuscate`
- `payload-cipher.js`: lớp stream cipher ChaCha20 20-round cho bytecode đã serialize, dùng key/nonce ngẫu nhiên riêng cho mỗi build
- `native/payload_encoder.cpp`: encoder C++20 độc lập và bài kiểm tra parity; Full VM runtime 1.4.0 dùng payload ASCII85 với bảng ký tự xáo trộn theo từng build
- `scripts/build-native-encoder.mjs`: tự biên dịch native encoder khi compiler C++ có sẵn; thiếu compiler thì bot dùng WebAssembly/JavaScript fallback
- `tests/native-encoder-smoke.mjs`: so sánh byte-for-byte native encoder với bản tham chiếu JavaScript
- `web-fetcher.js`: bộ fetch HTTPS có DNS pinning, chặn SSRF, giới hạn thời gian và kích thước phản hồi
- `validatePrototypeTree()` và `randomizeConstantPool()`: xác thực prototype/IR và xáo trộn constant pool riêng cho từng prototype trước khi serialize
- `encodePayloadAscii85()`: mã hóa 4 byte thành 5 ký tự in được bằng alphabet 85 ký tự ngẫu nhiên; decoder bung 4 byte/block thay vì tạo một string cho mỗi byte
- `web-fetcher.js`: bộ fetch HTTPS giới hạn dung lượng, timeout, redirect và chặn SSRF/IP nội bộ
- `tests/fetcher-smoke.mjs`: kiểm thử URL validation, DNS pinning, redirect, MIME, UTF-8 và giới hạn dung lượng
- `validatePrototypeTree()`: xác thực cấu trúc IR/prototype, opcode, thanh ghi, upvalue, jump target và operand layout trước khi serialize
- `AsyncLocalStorage`: cô lập khóa và bootstrap literal pool giữa các lần build obfuscate đồng thời
- Các vùng payload của VM đầy đủ được xác thực bằng HMAC-SHA256, kể cả trên Lua runtime không có bitwise native
- `accelerator.wasm`: tăng tốc phần mã hóa payload
- `package.json`: dependencies và lệnh start
- `.env.example`: mẫu biến môi trường

## Biến môi trường

| Tên | Bắt buộc | Ý nghĩa |
| --- | --- | --- |
| `DISCORD_TOKEN` | Có | Token của Discord Bot |
| `CLIENT_ID` | Có | Application ID của ứng dụng Discord |
| `GUILD_ID` | Không | ID server thử nghiệm tùy chọn; nếu để trống bot dùng server thử nghiệm mặc định. Server công khai được cấu hình riêng trong mã nguồn |
| `TDEV_MAX_CONCURRENT_JOBS` | Không | Mặc định `1` để giảm đỉnh CPU trên hosting Free; đặt `2` chỉ khi đã theo dõi CPU và còn dư tải |
| `TDEV_MAX_QUEUED_JOBS` | Không | Mặc định `12` yêu cầu chờ; có thể giảm nếu muốn giới hạn hàng đợi |
| `TDEV_DATA_DIR` | Không | Thư mục lưu chấp thuận ToS; mặc định `./data` (cần giữ dữ liệu này qua các lần restart/deploy) |
| `TDEV_MEMORY_GUARD_MB` | Không | Mặc định `440` MB RSS; `0` tắt memory guard; giá trị được giới hạn trong khoảng `0–4096` MB |
| `TDEV_VM_NATIVE_PATH` | Không | Đường dẫn override tới native encoder; mặc định `./build/tdev-payload-encoder` |
| `TDEV_VM_ENCODER_VERIFY` | Không | Đặt `1` để kiểm tra lại toàn bộ output native bằng JavaScript (dùng khi debug; mặc định tắt để tránh lặp CPU) |
| `CXX` | Không | Tên compiler C++20; mặc định `g++` |

Không gửi token trong chat và không commit tệp `.env` lên GitHub.

### Dùng tệp .env khi chạy cục bộ

Sao chép `.env.example` thành `.env`, sau đó điền:

```env
DISCORD_TOKEN=TOKEN_BOT_CUA_BAN
CLIENT_ID=APPLICATION_ID_CUA_BAN
GUILD_ID=ID_SERVER_THU_NGHIEM
```

`GUILD_ID` tùy chọn ghi đè ID server thử nghiệm mặc định; để trống sẽ dùng ID mặc định. Bot đồng bộ lệnh riêng vào server thử nghiệm và server công khai đã cấu hình, không đăng ký slash command toàn ứng dụng.

### Dùng biến môi trường trên Wispbyte

1. Mở server → **Startup** → **Server Configuration**.
2. Thêm hoặc điền ba biến `DISCORD_TOKEN`, `CLIENT_ID`, `GUILD_ID`.
3. `GUILD_ID` là ID server thử nghiệm tùy chọn; nếu để trống, bot dùng server thử nghiệm mặc định. Bot đồng bộ lệnh ở server thử nghiệm và server công khai đã cấu hình, không đăng ký lệnh toàn ứng dụng.
4. Không cần tải tệp `.env` lên Wispbyte nếu đã khai báo đủ biến trong Startup.

Nếu dùng tệp `.env` thay cho giao diện biến môi trường, đặt nó ở thư mục gốc của project cùng cấp với `package.json`. Không đưa tệp thật lên GitHub.

## Thiết lập Wispbyte

1. Trong Wispbyte, mở **GitHub Integration**, kết nối GitHub, chọn repository `thomaderobloxtools/thodev` và nhánh `main`. Cấp quyền truy cập repository khi GitHub hỏi. Nếu giao diện không kết nối được, dùng cách upload source qua Files.
2. Đặt startup command là:

   ```bash
   npm start
   ```

3. Đảm bảo dependencies được cài từ `package.json`. Nếu panel không tự cài, chạy trong Console:

   ```bash
   npm install
   ```

4. Khai báo các biến môi trường trong phần trên. Để mặc định `TDEV_MAX_CONCURRENT_JOBS=1` và `TDEV_MAX_QUEUED_JOBS=12` để hạn chế các đợt CPU tăng cao. Khi khởi động, `npm start` sẽ thử biên dịch native encoder; nếu `g++` không có sẵn, bot tự dùng WebAssembly/JavaScript fallback.
5. Trong Discord Developer Portal → **Bot** → **Privileged Gateway Intents**, bật **Message Content Intent** rồi lưu thay đổi. Bot cần quyền này để đọc lệnh văn bản `+obfvf`.
6. Khi bot khởi động, nó đồng bộ `/obfuscate`, `/fetch` và `/help` vào server thử nghiệm cùng server công khai đã cấu hình. Người dùng phải gửi `+obfvf` và nhấn **Accept** trước khi dùng các lệnh obfuscate; `/fetch` không yêu cầu xác nhận ToS.
7. Giữ thư mục `data/` trên Wispbyte để bảo toàn xác nhận ToS qua lần khởi động lại hoặc triển khai. Không đưa dữ liệu này lên GitHub.

## Slash commands

### +obfvf

- Gửi lệnh văn bản `+obfvf` trong server để xem Terms of Service bằng tiếng Anh và tiếng Việt.
- Nhấn **Accept** để lưu chấp thuận theo Discord user ID. Nhấn **Decline** để khóa slash commands; nút chỉ có người gửi yêu cầu ToS được sử dụng.
- Nếu người đã xác nhận gửi `+obfvf` lần nữa, bot trả lời `You have already verified.` thay vì gửi lại điều khoản.
- Bản ghi lưu Discord user ID, phiên bản điều khoản và thời điểm chấp thuận trong `TDEV_DATA_DIR` (mặc định `./data`).
- Phải bật **Message Content Intent** trong Discord Developer Portal → Bot → Privileged Gateway Intents.


### /obfuscate

Chỉ có **một lệnh /obfuscate**. Ngay trong lệnh này chọn đúng một lựa chọn:

- **Upload File (Recommend)**: đính kèm một tệp `.lua`, `.luau` hoặc `.txt` trong trường file, tối đa **10 MB**; đây là cách nhập được khuyến nghị.
- **Input Code**: chọn lựa chọn này rồi nhấn Enter; bot mở một hộp thoại **Input Code** riêng có ô nhập nhiều dòng để dán source, tối đa **4.000 ký tự**.
- Trường `mode` mặc định là **Fast Native**: giữ native Luau execution, chỉ đổi tên local/parameter/loop variables theo scope; global Roblox API, property, method và table key giữ nguyên.
- Chọn **Full VM** khi cần virtualize bytecode và chấp nhận runtime overhead lớn hơn; không khuyến nghị cho code chạy mỗi frame, callback dày hoặc vòng lặp nặng.
- Không có lệnh con `upload-file` / `input-code`; `option` chỉ chọn cách nhập source, `mode` chọn chế độ obfuscation.
- Không chọn hoặc gửi đồng thời cả hai cách nhập.
- Người dùng phải gửi `+obfvf` và nhấn **Accept** trước khi sử dụng `/help` hoặc `/obfuscate`. Chấp thuận được lưu theo Discord user ID trong `data/tos-acceptances.json`; **Decline** sẽ khóa slash commands.
- Bot trả lời bằng `Wait Process...`, thanh tiến trình và nút đỏ **Stop Obfuscate** ở phía dưới. Chỉ người khởi chạy mới được dừng job; khi dừng, worker bị kết thúc và bot hiện embed đỏ `Stop Process Obfuscate` cùng phần trăm cuối cùng. Với file từ 1 MiB trở lên sẽ có thêm embed xanh nhạt trong lúc xử lý.
- Tệp kết quả có tên ngẫu nhiên gồm đúng 20 chữ số và phần mở rộng `.txt`.
- Lỗi được trả về bằng embed tiếng Anh với màu `#393A41`; lỗi cú pháp hiển thị vị trí dòng và cột nếu có.
- File output `/obfuscate` gồm Full VM output dùng comment `--// Obfuscator by thodev 1.4.0 [thodev.site]`, một dòng trống và runtime minify bắt đầu bằng `return(function(...)`; Fast Native giữ cấu trúc source gốc, đổi tên local theo lexical scope và thêm marker `Fast Native`, không tạo interpreter runtime.
- Thời gian xử lý hiển thị ngay trong cùng tin nhắn gửi file: `Complete in ...`.


### `/fetch` và `.ftc`

- `/fetch`: nhập một URL HTTPS công khai vào trường `url`.
- `.ftc <URL>`: gửi lệnh văn bản trong server; bot trả lời trực tiếp tin nhắn lệnh và cập nhật chính embed trạng thái đó.
- Embed hiển thị trạng thái, URL cuối, Content-Type, dung lượng, thời gian fetch và số lần redirect; file source được gửi dưới dạng `.txt` với tên ngẫu nhiên gồm 20 chữ số.
- Chỉ nhận HTTPS cổng 443 và nội dung dạng văn bản/source; tối đa 1 MiB, timeout 12 giây và tối đa 4 redirect. DNS được kiểm tra trước từng lần kết nối; địa chỉ loopback, private, link-local, metadata và mạng nội bộ bị chặn.
- Không hỗ trợ tải file nhị phân, file lớn hoặc URL HTTP thường. Lệnh fetch độc lập với xác nhận ToS của obfuscator.


### /help

Hiển thị các dialect được hỗ trợ: Roblox, Luau, LuaJIT, Lua 5.5, Lua 5.4, Lua 5.3, Lua 5.2 và Lua 5.1.

## Giới hạn xử lý

Bot `/obfuscate` nhận source tối đa **10 MB**. Discord cũng áp dụng giới hạn upload riêng theo tài khoản và server; bot sẽ dùng giới hạn thực tế Discord gửi trong interaction nếu thấp hơn giới hạn của lệnh. Wispbyte Free mặc định 512 MB RAM. Bot theo dõi RSS của toàn process; mặc định khi vượt `TDEV_MEMORY_GUARD_MB=440` MB trong hai lần đo liên tiếp, bot chỉ dừng worker đang xử lý và báo lỗi an toàn thay vì cố chạy tiếp đến khi hosting kill cả bot. Đặt `TDEV_MEMORY_GUARD_MB=0` để chủ động tắt guard; không nên tắt trên gói RAM thấp. Nếu gói hosting của bạn có RAM lớn hơn, chỉ tăng ngưỡng sau khi kiểm tra biểu đồ RAM thực tế; không nên đặt bằng toàn bộ RAM được cấp. Thanh tiến độ chỉ tăng khi các giai đoạn xử lý thật hoàn tất: tokenize, parse, compile, VM transforms, serialize, payload encode và runtime generation; không dùng bộ đếm thời gian giả. Bot dùng hàng đợi FIFO có giới hạn. Các source nhẹ không quá 256 KB được phép chạy tối đa `TDEV_MAX_CONCURRENT_JOBS` worker (mặc định 1); source 256 KB–1 MiB chạy một mình và source lớn hơn 1 MiB cũng chạy độc quyền. Worker nhẹ được giới hạn heap ở 96 MB, worker trung bình 160 MB, worker lớn giữ 256 MB; memory guard RSS toàn tiến trình vẫn hoạt động. Mặc định có tối đa 12 yêu cầu chờ. Nếu Wispbyte đã khai báo `TDEV_MAX_CONCURRENT_JOBS=1` từ trước, đổi thành `2` trong Startup để cho phép hai tác vụ nhẹ chạy đồng thời; tác vụ trung bình/lớn vẫn không chạy song song. Theo dõi biểu đồ RAM trong lúc thử nghiệm và giảm về `1` nếu thấy RSS tiến sát ngưỡng.

**Fast Native (mặc định)** không serialize hay chạy VM bytecode. Parser giữ lại lexical scope, đổi tên local/parameter/loop variable theo binding, đồng thời giữ nguyên global Roblox API, field/method name, table key và native control flow. Output vẫn chạy bằng native Luau compiler/interpreter; do đó không thêm dispatch loop vào callback/heartbeat. Đây là chế độ ưu tiên hiệu năng, nhưng mức bảo vệ chủ yếu là identifier obfuscation — không tương đương Luraph/Full VM. Khi source dùng `debug` introspection, chế độ này giữ nguyên source để tránh đổi thông tin debug.

**Full VM** giữ các lớp VM hiện có: serialized bytecode được mã hóa ChaCha20 20-round, đóng gói ASCII85 theo alphabet per-build (4 byte thành 5 ký tự, khoảng 1,25x), xác thực HMAC-SHA256 trước khi giải mã block, rồi kiểm tra checksum và parse prototype. Opcode được validate/cache ở startup; `STACK_*` dùng direct handler; `SUPER_MOVE` không dùng temporary stack table; junk/CFF ở mức thấp. Dù vậy, các function đã virtualize vẫn chạy qua interpreter dispatch loop và có thể chậm đáng kể hơn native Luau khi có nhiều vòng lặp/callback/table access. Chọn Full VM chỉ khi chấp nhận tradeoff runtime; không khẳng định mọi script sẽ hết lag hoặc có độ bảo vệ ngang một dịch vụ thương mại. Key/nonce phải nằm trong output để script chạy offline nên không thể bảo đảm chống dịch ngược tuyệt đối.

CI chạy Full VM output trên Lua 5.1, 5.2, 5.3, 5.4, Lua 5.5.1, LuaJIT và Luau CLI; test suite xác minh ChaCha20 bằng vector RFC 8439, hook `load/loadstring`, tamper detection và ASCII85 block round-trip. Fast Native có differential test kiểm tra shadowing, closure capture, method `self`, named table keys, generic-for và repeat scope. Workflow `Native Payload Encoder` vẫn biên dịch C++20, kiểm tra parity JavaScript/C++ và chạy Lua 5.1 regression qua native encoder như bài kiểm tra độc lập. Đây là các bài kiểm thử đại diện cho cú pháp và runtime cơ bản, không khẳng định mọi API Roblox hoặc toàn bộ cú pháp mở rộng đều được hỗ trợ. Những cú pháp VM chưa mô phỏng đầy đủ sẽ tiếp tục bị từ chối thay vì tạo output không đáng tin cậy.

Khi bot khởi động, Console in `Build: Thodev Bot 1.9 | Obfuscator 1.4.0 | Adaptive queue + ToS gate` để bạn xác nhận Wispbyte đã lấy đúng bản phát hành.

Fast Native và Full VM là hai profile riêng. Fast Native giữ native Luau execution và chỉ đổi tên local theo AST scope; Full VM dùng ASCII85/HMAC/ChaCha20 và VM interpreter với runtime overhead tương ứng. Benchmark CI chạy CLI Lua/Luau không thay thế thử nghiệm Roblox Studio trên thiết bị thật. Hai profile có mục đích khác nhau: Fast Native ưu tiên frame-time, Full VM ưu tiên virtualize bytecode nhưng có thể làm game chậm/đơ nếu script có nhiều lệnh hoặc callback. Không tự động bật anti-debug, anti-cheat hay executor-evasion behavior. Các nguồn dumper được dùng để thiết kế regression cho dynamic-loader hook và đối chiếu hành vi environment/bytecode, không được xem là bằng chứng rằng mọi executor hoặc decompiler đều đã bị vô hiệu hóa.

Bot status: `+obfvf | /help | /obfuscate | /fetch | .ftc <URL>`. Bản ghi chấp thuận ToS gồm Discord user ID, phiên bản điều khoản và thời điểm chấp thuận, được lưu trong `TDEV_DATA_DIR` (mặc định `./data`). Không commit hoặc xoá thư mục này khi triển khai; nếu thư mục dữ liệu bị mất, người dùng cần xác nhận ToS lại.

## Cập nhật code

Sau khi chỉnh sửa và push lên nhánh `main`, dùng chức năng Sync/Deploy của Wispbyte để lấy code mới, sau đó Restart server. `index.html` không nằm trong quy trình chạy bot.
