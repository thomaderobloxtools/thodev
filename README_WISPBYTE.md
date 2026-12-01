# Thodev Discord Bot — Node.js / Wispbyte

Bot Discord chạy độc lập bằng Node.js. Tệp `index.html` vẫn được giữ nguyên trong repo và không được dùng làm trang web hay entry point trên Wispbyte.

## Yêu cầu

- Node.js 22 trở lên (ưu tiên bản LTS mới nhất Wispbyte đang cung cấp)
- Wispbyte server chọn runtime Node.js
- Discord Bot Token và Application ID

## Tệp chính

- `index.js`: khởi động bot, đồng bộ slash commands và nhận lệnh
- `obfuscate-worker.js`: chạy tác vụ obfuscate trong worker thread
- `obfuscator.js`: lõi Tdev VM
- `accelerator.wasm`: tăng tốc phần mã hóa payload
- `package.json`: dependencies và lệnh start
- `.env.example`: mẫu biến môi trường

## Biến môi trường

| Tên | Bắt buộc | Ý nghĩa |
| --- | --- | --- |
| `DISCORD_TOKEN` | Có | Token của Discord Bot |
| `CLIENT_ID` | Có | Application ID của ứng dụng Discord |
| `GUILD_ID` | Không | ID server thử nghiệm; điền để đăng ký lệnh riêng server đó |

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

4. Khai báo biến môi trường như phần trên rồi Start server.
5. Khi bot khởi động, nó tự đồng bộ hai slash command `/obfuscator` và `/help`. Để lệnh xuất hiện nhanh trong server thử nghiệm, hãy điền `GUILD_ID`; để trống sẽ đăng ký toàn ứng dụng và có thể cần thời gian đồng bộ.

## Slash commands

### /obfuscator file

- Chỉ khả dụng trong server Discord, không sử dụng được trong DM.
- Bắt buộc đính kèm một tệp.
- Nhận `.lua`, `.luau` hoặc `.txt`.
- Giới hạn bot: **20 MiB** cho source (giới hạn thực tế còn phụ thuộc Discord upload limit của người dùng).
- Bot trả lời công khai trong cùng kênh bằng `Wait for obfuscator,...`, sau đó sửa tin nhắn thành kết quả.
- Tệp kết quả luôn có tên `tdev_obfuscator.txt`.
- File output gồm một dòng comment tiêu đề và một dòng code runtime.
- Thời gian xử lý hiển thị ngay trong cùng tin nhắn gửi file: `Complete in ...`.

### /obfuscator input-code

Mở modal **Input Code** để dán Lua/Luau source trực tiếp. Bộ nhận diện tự động phân tích cú pháp và chỉ định Luau khi tên file là `.luau` hoặc có cú pháp/dòng chỉ thị Luau. Giới hạn biểu mẫu là 4.000 ký tự, phù hợp để kiểm tra các đoạn ngắn như `print("hello")`. Sau khi gửi, bot trả lời và kết quả công khai trong cùng kênh.

### /help

Hiển thị các dialect được hỗ trợ: Roblox, Luau, LuaJIT, Lua 5.5 (Beta), Lua 5.4, Lua 5.3, Lua 5.2 và Lua 5.1.

## Giới hạn xử lý

Bot nhận source tối đa **20 MiB**. Discord cũng áp dụng giới hạn upload riêng theo tài khoản và server; bot sẽ dùng giới hạn thực tế Discord gửi trong interaction nếu thấp hơn 20 MiB. Wispbyte Free mặc định 512 MB RAM, vì vậy source rất lớn vẫn có thể vượt bộ nhớ dành cho worker và bị từ chối khi xử lý. Bot chỉ xử lý một yêu cầu tại một thời điểm và worker có giới hạn bộ nhớ để tránh ảnh hưởng tiến trình gateway. Nếu thường xuyên cần xử lý source lớn, hãy kiểm tra biểu đồ RAM và log sau mỗi lần test.

Bootstrap literals dùng rolling stream cipher kết hợp mã hóa Base94 với bảng ký tự được xáo trộn cho từng payload. Runtime Lua được ghép thành một dòng bằng dấu cách giữa các đoạn mã hoàn chỉnh, không dùng bộ minifier token-by-token.

Bot status: `/help | /obfuscator`.

## Cập nhật code

Sau khi chỉnh sửa và push lên nhánh `main`, dùng chức năng Sync/Deploy của Wispbyte để lấy code mới, sau đó Restart server. `index.html` không nằm trong quy trình chạy bot.
