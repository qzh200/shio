import React from "react";
import ReactDOM from "react-dom/client";
import { getCurrentWindow } from "@tauri-apps/api/window";
import App from "./App";
import "./index.css";

// 浏览器预览（非 Tauri 环境）下安装最小 IPC / 事件 mock；生产构建会被摇树移除。
if (import.meta.env.DEV) {
  await import("./lib/devMock");
}

document.documentElement.dataset.window = getCurrentWindow().label;

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
