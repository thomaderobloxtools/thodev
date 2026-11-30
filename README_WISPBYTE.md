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

### /obfuscator

- Bắt buộc đính kèm một tệp.
- Chỉ nhận `.lua` hoặc `.txt`.
- Không có ô nhập source, không có modal.
- Tải tệp kết quả xuống dưới dạng `.lua`.

### /help

Hiển thị các dialect được hỗ trợ: Roblox, Luau, LuaJIT, Lua 5.5 (Beta), Lua 5.4, Lua 5.3, Lua 5.2 và Lua 5.1.

## Giới hạn tệp

Tdev VM hiện giữ giới hạn source ở **6 MiB**. Discord hiện cho phép người dùng thường tải tối đa 20 MB và Nitro Basic tối đa 50 MB, nhưng mức tải lên không phải mức xử lý của bot. Wispbyte Free mặc định 512 MB RAM; không an toàn để nâng bộ biên dịch VM lên 50 MB source khi chưa có kiểm thử tải và đo RAM thực tế. Bot sẽ từ chối file lớn hơn 6 MiB trước khi tải về để tránh làm quá tải server. Nếu cần xử lý file 50 MB, cần nâng RAM và kiểm thử lại lõi VM riêng trước khi đổi hằng số giới hạn.

## Cập nhật code

Sau khi chỉnh sửa và push lên nhánh `main`, dùng chức năng Sync/Deploy của Wispbyte để lấy code mới, sau đó Restart server. `index.html` không nằm trong quy trình chạy bot.
