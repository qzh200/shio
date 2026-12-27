import { describe, expect, it, vi } from "vitest";

const render = vi.hoisted(() => vi.fn());
const createRoot = vi.hoisted(() => vi.fn(() => ({ render })));
vi.mock("react-dom/client", () => ({ createRoot, default: { createRoot } }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ label: "main" }) }));
vi.mock("./App", () => ({ default: () => null }));

describe("main entry", () => {
  it("mounts the app into the root element and records the window label", async () => {
    document.body.innerHTML = '<div id="root"></div>';
    document.documentElement.dataset.window = "";
    await import("./main");
    expect(document.documentElement.dataset.window).toBe("main");
    expect(createRoot).toHaveBeenCalledWith(document.getElementById("root"));
    expect(render).toHaveBeenCalledTimes(1);
  });
});
