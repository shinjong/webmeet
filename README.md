# webmeet

網頁版線上會議工具（開發中）。

## 檔案結構

```
webmeet/
├── index.html   # 主頁面
├── style.css    # 樣式
├── app.js       # 程式邏輯
└── README.md
```

## 目前功能

- 輸入名稱與會議室代碼，或自動產生代碼
- 開啟攝影機與麥克風預覽，可切換開關
- 複製會議室代碼

> 目前只有本機預覽，尚未連線到其他參與者。多人連線需要再加上信令伺服器（signaling）與 WebRTC 點對點連線。

## 使用方式

攝影機與麥克風只能在 HTTPS 或 `localhost` 下使用，直接雙擊開啟 `index.html` 可能無法取得權限。建議用 GitHub Pages：

1. 到儲存庫的 **Settings → Pages**
2. Source 選 **Deploy from a branch**，分支選 `main`、資料夾選 `/ (root)`
3. 儲存後約一分鐘，網址為 `https://shinjong.github.io/webmeet/`

## 待辦

- [ ] 決定功能範圍（視訊、語音、文字聊天、螢幕分享）
- [ ] 加入信令伺服器，讓多人可進入同一會議室
- [ ] 實作 WebRTC 點對點連線
