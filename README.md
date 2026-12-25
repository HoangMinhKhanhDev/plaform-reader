# Platform Reader

Ứng dụng đọc tài liệu offline trên trình duyệt (PWA): PDF, Word, Excel, PowerPoint, EPUB, ODT, RTF, TXT, Markdown, HTML và ảnh. Lõi đọc file viết bằng Rust/WASM — chạy hoàn toàn offline sau lần tải đầu, không quảng cáo, không tài khoản.

**Dùng ngay:** https://hoangminhkhanhdev.github.io/plaform-reader/

Mở link trên điện thoại (Chrome Android / Safari iPhone) → bấm **Cài app** để cài icon ra màn hình chính và dùng như app native.

Thư mục gốc của repo này chính là bản web tĩnh phục vụ GitHub Pages (`index.html`, `app.js`, `styles.css`, `sw.js`, lõi `doccore.wasm`, bộ đọc PDF trong `vendor/pdfjs/`, file mẫu trong `samples/`). Cập nhật = tải bản mới đè lên rồi commit; người dùng cũ mở lại app là tự cập nhật.

License: Apache-2.0 (xem `LICENSE`).
