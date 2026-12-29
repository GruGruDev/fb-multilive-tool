# FB Multi-Live Control Center

Tool quản lý và phát Live đa luồng (nhiều tài khoản Facebook cá nhân + Fanpage) từ 1 màn hình Web Dashboard, tích hợp nhận RTMP từ PRISM Live Studio (MediaMTX + FFmpeg) và Widget tổng hợp bình luận.

## Cài đặt nhanh

```bash
npm install
npx playwright install chromium
```

Khởi động server:

```bash
npm start
```

Mở trình duyệt tại `http://localhost:3456` (Widget bình luận tại `http://localhost:3456/comments.html`).
