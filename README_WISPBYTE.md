# Thodev 1.2 — Discord Bot / Wispbyte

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
- `obfuscator.js`: lõi VM đầy đủ cho `/obfuscate`
- `simple-obfuscator.js`: payload `@ $ [ ]`, ma trận nibble/lịch khóa ngẫu nhiên và mini-VM bytecode số cho `/obfuscate-simple`
- Các vùng payload của VM đầy đủ được xác thực bằng HMAC-SHA256, kể cả trên Lua runtime không có bitwise native
- `accelerator.wasm`: tăng tốc phần mã hóa payload
- `package.json`: dependencies và lệnh start
- `.env.example`: mẫu biến môi trường

## Biến môi trường

| Tên | Bắt buộc | Ý nghĩa |
| --- | --- | --- |
| `DISCORD_TOKEN` | Có | Token của Discord Bot |
| `CLIENT_ID` | Có | Application ID của ứng dụng Discord |
| `GUILD_ID` | Không | ID server thử nghiệm; điền để đăng ký lệnh riêng server đó |
| `TDEV_MAX_CONCURRENT_JOBS` | Không | Mặc định `2`; chỉ các tác vụ nhẹ (tối đa 256 KB) mới được chạy song song, tác vụ lớn chạy độc quyền |
| `TDEV_MAX_QUEUED_JOBS` | Không | Mặc định `12` yêu cầu chờ; có thể giảm nếu muốn giới hạn hàng đợi |
| `TDEV_DATA_DIR` | Không | Thư mục lưu chấp thuận ToS; mặc định `./data` (cần giữ dữ liệu này qua các lần restart/deploy) |
| `TDEV_MEMORY_GUARD_MB` | Không | Mặc định `440` MB RSS; `0` tắt memory guard; giá trị được giới hạn trong khoảng `0–4096` MB |

Không gửi token trong chat và không commit tệp `.env` lên GitHub.

### Dùng tệp .env khi chạy cục bộ

Sao chép `.env.example` thành `.env`, sau đó điền:

```env
DISCORD_TOKEN=TOKEN_BOT_CUA_BAN
CLIENT_ID=APPLICATION_ID_CUA_BAN
GUILD_ID=ID_SERVER_THU_NGHIEM
```

Nếu muốn đăng ký lệnh toàn ứng dụng, để `GUILD_ID` trống. Slash command toàn ứng dụng có thể cần thời gian để xuất hiện.

### Dùng biến môi trường trên Wispbyte

1. Mở server → **Startup** → **Server Configuration**.
2. Thêm hoặc điền ba biến `DISCORD_TOKEN`, `CLIENT_ID`, `GUILD_ID`.
3. Để `GUILD_ID` trống nếu muốn đăng ký lệnh toàn ứng dụng.
4. Không cần tải tệp `.env` lên Wispbyte nếu đã khai báo đủ biến trong Startup.

Nếu dùng tệp `.env` thay cho giao diện biến môi trường, đặt nó ở thư mục gốc của project cùng cấp với `package.json`. Không đưa tệp thật lên GitHub.

## Thiết lập Wispbyte

1. Trong Wispbyte, mở **GitHub Integration**, kết nối GitHub, chọn repo riêng tư `thomaderobloxtools/thodev` và nhánh `main`. Cấp quyền cho Wispbyte truy cập repo riêng tư khi GitHub hỏi. Nếu giao diện không cho kết nối repo riêng tư, dùng cách upload source qua Files.
2. Đặt startup command là:

   ```bash
   npm start
   ```

3. Đảm bảo dependencies được cài từ `package.json`. Nếu panel không tự cài, chạy trong Console:

   ```bash
   npm install
   ```

4. Khai báo các biến môi trường trong phần trên. Để mặc định `TDEV_MAX_CONCURRENT_JOBS=2` và `TDEV_MAX_QUEUED_JOBS=12`; nếu biểu đồ RAM tăng cao, đổi concurrency về `1`.
5. Trong Discord Developer Portal → **Bot** → **Privileged Gateway Intents**, bật **Message Content Intent** rồi lưu thay đổi. Bot cần quyền này để đọc lệnh văn bản `+obfvf`.
6. Khi bot khởi động, nó tự đồng bộ `/obfuscate`, `/obfuscate-simple` và `/help`. Người dùng phải gửi `+obfvf` và nhấn **Accept** trước khi dùng slash commands. Để lệnh slash xuất hiện nhanh trong server thử nghiệm, hãy điền `GUILD_ID`; để trống sẽ đăng ký toàn ứng dụng và có thể cần thời gian đồng bộ.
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

- **Upload File**: đính kèm một tệp `.lua`, `.luau` hoặc `.txt` trong trường file, tối đa **10 MB**.
- **Input Code**: chọn lựa chọn này rồi nhấn Enter; bot mở một hộp thoại **Input Code** riêng có ô nhập nhiều dòng để dán source, tối đa **4.000 ký tự**.
- Không có lệnh con `upload-file` / `input-code` và không có trường `mode`.
- Không chọn hoặc gửi đồng thời cả hai cách nhập.
- Người dùng phải gửi `+obfvf` và nhấn **Accept** trước khi sử dụng `/help` hoặc `/obfuscate`. Chấp thuận được lưu theo Discord user ID trong `data/tos-acceptances.json`; **Decline** sẽ khóa slash commands.
- Bot trả lời bằng `Wait Process...`, thanh tiến trình và nút đỏ **Stop Obfuscate** ở phía dưới. Chỉ người khởi chạy mới được dừng job; khi dừng, worker bị kết thúc và bot hiện embed đỏ `Stop Process Obfuscate` cùng phần trăm cuối cùng. Với file từ 1 MiB trở lên sẽ có thêm embed xanh nhạt trong lúc xử lý.
- Tệp kết quả có tên ngẫu nhiên gồm đúng 20 chữ số và phần mở rộng `.txt`.
- Lỗi được trả về bằng embed tiếng Anh với màu `#393A41`; lỗi cú pháp hiển thị vị trí dòng và cột nếu có.
- File output `/obfuscate` gồm comment tiêu đề `--// Obfuscator by thodev 1.0 [thodev.site]`, một dòng trống và một dòng code runtime minify.
- Thời gian xử lý hiển thị ngay trong cùng tin nhắn gửi file: `Complete in ...`.


### /obfuscate-simple

Lệnh riêng cho script nhỏ, ưu tiên thời gian tạo output và runtime nhẹ hơn `/obfuscate`:

- **Upload File**: đính kèm `.lua`, `.luau` hoặc `.txt`, giới hạn **500 KB**.
- **Input Code**: dùng modal nhập tối đa **4.000 ký tự** như lệnh chính.
- Mỗi byte được mã hóa thành 4 ký tự chỉ dùng `@`, `$`, `[` và `]`; hai ma trận nibble cùng hai ma trận lịch khóa được tạo ngẫu nhiên theo từng output.
- Loader chạy mini-VM bytecode với 6 opcode số ngẫu nhiên, giải mã theo khối 128 byte, cập nhật khóa theo trạng thái byte trước và kiểm tra rolling integrity hash trước khi nạp source.
- Output gồm đúng 2 dòng: comment tiêu đề và một dòng Lua minify. Chế độ này cần môi trường đích hỗ trợ `loadstring` hoặc `load`.
- Những lớp này làm phân tích tĩnh khó hơn nhưng không phải mã hóa mật mã và không thể bảo đảm chống deobfuscate tuyệt đối; source vẫn có thể được lấy lại khi runtime giải mã. Với script cần mức bảo vệ cao nhất, dùng `/obfuscate` VM đầy đủ.
### /help

Hiển thị các dialect được hỗ trợ: Roblox, Luau, LuaJIT, Lua 5.5, Lua 5.4, Lua 5.3, Lua 5.2 và Lua 5.1.

## Giới hạn xử lý

Bot `/obfuscate` nhận source tối đa **10 MB**; `/obfuscate-simple` giới hạn upload ở **500 KB**. Discord cũng áp dụng giới hạn upload riêng theo tài khoản và server; bot sẽ dùng giới hạn thực tế Discord gửi trong interaction nếu thấp hơn giới hạn của lệnh. Wispbyte Free mặc định 512 MB RAM. Bot theo dõi RSS của toàn process; mặc định khi vượt `TDEV_MEMORY_GUARD_MB=440` MB trong hai lần đo liên tiếp, bot chỉ dừng worker đang xử lý và báo lỗi an toàn thay vì cố chạy tiếp đến khi hosting kill cả bot. Đặt `TDEV_MEMORY_GUARD_MB=0` để chủ động tắt guard; không nên tắt trên gói RAM thấp. Nếu gói hosting của bạn có RAM lớn hơn, chỉ tăng ngưỡng sau khi kiểm tra biểu đồ RAM thực tế; không nên đặt bằng toàn bộ RAM được cấp. Thanh tiến độ chỉ tăng khi các giai đoạn xử lý thật hoàn tất: tokenize, parse, compile, VM transforms, serialize, payload encode và runtime generation; không dùng bộ đếm thời gian giả. Bot dùng hàng đợi FIFO có giới hạn. Các source nhẹ không quá 256 KB được phép chạy tối đa `TDEV_MAX_CONCURRENT_JOBS` worker (mặc định 2); source 256 KB–1 MiB chạy một mình và source lớn hơn 1 MiB cũng chạy độc quyền. Worker nhẹ được giới hạn heap ở 96 MB, worker trung bình 160 MB, worker lớn giữ 256 MB; memory guard RSS toàn tiến trình vẫn hoạt động. Mặc định có tối đa 12 yêu cầu chờ. Nếu Wispbyte đã khai báo `TDEV_MAX_CONCURRENT_JOBS=1` từ trước, đổi thành `2` trong Startup để cho phép hai tác vụ nhẹ chạy đồng thời; tác vụ trung bình/lớn vẫn không chạy song song. Theo dõi biểu đồ RAM trong lúc thử nghiệm và giảm về `1` nếu thấy RSS tiến sát ngưỡng.

Bootstrap literals dùng stream cipher theo block và Base94 với bảng 94 ký tự được xáo trộn riêng cho từng payload; key capsule được giữ ở dạng byte thô, không chuyển qua UTF-8. Runtime Lua được ghép thành một dòng bằng khoảng trắng giữa các đoạn mã hoàn chỉnh, không dùng bộ minifier token-by-token.

CI chạy output VM đầy đủ trên Lua 5.1, 5.2, 5.3, 5.4, Lua 5.5.1, LuaJIT và Luau CLI; các bài smoke test cũng chạy output `/obfuscate-simple` trên runtime Lua được cấu hình. Đây là các bài kiểm thử đại diện cho cú pháp và runtime cơ bản, không khẳng định mọi API Roblox hoặc toàn bộ cú pháp mở rộng đều được hỗ trợ. Những cú pháp VM chưa mô phỏng đầy đủ sẽ tiếp tục bị từ chối thay vì tạo output không đáng tin cậy.

Khi bot khởi động, Console in `Build: Thodev 1.2 | Adaptive queue + ToS gate` để bạn xác nhận Wispbyte đã lấy đúng bản phát hành.

Bootstrap bắt đầu bằng một closure ngoài cùng nhận các primitive `byte`, `char`, `sub`, `getfenv`, `loadstring` và `load` qua tham số; các lớp IIFE hiện hữu tiếp tục giữ nguyên. Thuật toán payload, checksum, VM dispatcher và runtime guards không bị thay đổi. Decoder payload vẫn đọc/kiểm tra buffer trước khi parse; chưa chuyển sang tail-call streaming theo từng byte vì cần một thiết kế riêng và bộ test tương thích đầy đủ cho mọi runtime.

Bot status: `+obfvf | /help | /obfuscate | /obfuscate-simple`. Bản ghi chấp thuận ToS gồm Discord user ID, phiên bản điều khoản và thời điểm chấp thuận, được lưu trong `TDEV_DATA_DIR` (mặc định `./data`). Không commit hoặc xoá thư mục này khi triển khai; nếu thư mục dữ liệu bị mất, người dùng cần xác nhận ToS lại.

## Cập nhật code

Sau khi chỉnh sửa và push lên nhánh `main`, dùng chức năng Sync/Deploy của Wispbyte để lấy code mới, sau đó Restart server. `index.html` không nằm trong quy trình chạy bot.
