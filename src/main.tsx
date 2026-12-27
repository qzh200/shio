import { StrictMode } from "react";
import ReactDOM from "react-dom/client";
import { getCurrentWindow } from "@tauri-apps/api/window";
import App from "./App";
import { applyTheme, resolveTheme, systemPrefersDark } from "./lib/theme";
import "./index.css";
document.documentElement.dataset.window = getCurrentWindow().label;
applyTheme(resolveTheme("system", systemPrefersDark()));
ReactDOM.createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
