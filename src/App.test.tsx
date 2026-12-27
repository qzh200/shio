import { act, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSettings } from "@/test/fixtures";
import { handleInvoke } from "@/test/tauri";
import type { ModelDownloadPayload, Settings } from "@/types";
import App from "./App";

const invokeMock = vi.hoisted(() => vi.fn());
const windowState = vi.hoisted(() => ({ label: "main" }));
const bus = await vi.hoisted(async () => (await import("@/test/tauri")).createEventMocks());
const toasterProps = vi.hoisted(() => ({ current: null as Record<string, unknown> | null }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ label: windowState.label }) }));
vi.mock("@/lib/api/events", () => bus.api);
vi.mock("sonner", () => ({
  Toaster: (props: Record<string, unknown>) => { toasterProps.current = props; return <div data-testid="toaster" data-theme={String(props.theme)} data-position={String(props.position)} />; },
  toast: { success: vi.fn(), error: vi.fn(), message: vi.fn() },
}));
vi.mock("@/components/layout/AppShell", async () => {
  const { useQuery } = await import("@tanstack/react-query");
  return {
    AppShell: () => {
      const settings = useQuery<Settings>({ queryKey: ["settings"], queryFn: () => invokeMock("get_settings") }).data;
      const downloads = useQuery<Record<string, ModelDownloadPayload>>({ queryKey: ["model-downloads"], queryFn: async () => ({}) }).data ?? {};
      const models = useQuery({ queryKey: ["speech-models"], queryFn: () => invokeMock("list_speech_models") }).data as unknown[] | undefined;
      const readiness = useQuery({ queryKey: ["engine-readiness"], queryFn: () => invokeMock("engine_readiness") }).data;
      return <div data-testid="main-shell">{`theme:${settings?.general.theme ?? "none"};lang:${settings?.translation.targetLanguage ?? "none"};download:${downloads.base?.downloaded ?? 0}/${downloads.base?.total ?? 0};models:${models?.length ?? "none"};ready:${String(readiness ?? "none")}`}</div>;
    },
  };
});
vi.mock("@/features/overlay/OverlayApp", () => ({ OverlayApp: () => <div data-testid="overlay-app">overlay</div> }));

const SETTINGS = makeSettings({ general: { ...makeSettings().general, theme: "dark" } });
function setupInvoke(overrides: Record<string, unknown> = {}) {
  invokeMock.mockImplementation(handleInvoke({ get_settings: SETTINGS, list_speech_models: [{ id: "base" }], engine_readiness: { ok: true }, ...overrides }));
}
beforeEach(() => { invokeMock.mockReset(); bus.reset(); windowState.label = "main"; toasterProps.current = null; setupInvoke(); });

describe("App", () => {
  it("renders the main shell with theme and toaster settings from loaded settings", async () => {
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("main-shell")).toHaveTextContent("theme:dark;lang:zh-CN"));
    expect(screen.getByTestId("toaster")).toHaveAttribute("data-theme", "dark");
    expect(screen.getByTestId("toaster")).toHaveAttribute("data-position", "bottom-right");
    expect(toasterProps.current?.closeButton).toBe(true);
    expect(invokeMock).toHaveBeenCalledWith("get_settings");
  });

  it("updates settings cache from settings-changed events", async () => {
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("main-shell")).toHaveTextContent(/theme:dark/));
    const next = makeSettings({ general: { ...SETTINGS.general, theme: "light" }, translation: { ...SETTINGS.translation, targetLanguage: "en" } });
    await act(async () => { bus.emit("settings-changed", next); });
    expect(await screen.findByText(/theme:light;lang:en/)).toBeInTheDocument();
    expect(screen.getByTestId("toaster")).toHaveAttribute("data-theme", "light");
  });

  it("tracks model download progress and invalidates model queries when finished", async () => {
    render(<App />);
    await screen.findByText(/models:1/);
    await act(async () => { bus.emit("model-download", { name: "base", downloaded: 5, total: 10, done: false }); });
    expect(await screen.findByText(/download:5\/10/)).toBeInTheDocument();
    expect(screen.getByText(/models:1/)).toBeInTheDocument();
    await act(async () => { bus.emit("model-download", { name: "base", downloaded: 10, total: 10, done: true }); });
    await waitFor(() => expect(invokeMock.mock.calls.filter(([cmd]) => cmd === "list_speech_models").length).toBeGreaterThanOrEqual(2));
    await waitFor(() => expect(invokeMock.mock.calls.filter(([cmd]) => cmd === "engine_readiness").length).toBeGreaterThanOrEqual(2));
  });

  it("logs subscription failures", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    bus.api.onSettingsChanged.mockRejectedValueOnce(new Error("listen failed"));
    render(<App />);
    await waitFor(() => expect(error).toHaveBeenCalledWith("订阅 settings-changed 事件失败", expect.any(Error)));
    error.mockRestore();
  });

  it("unsubscribes late listeners when disposed and unsubscribes on unmount", async () => {
    let resolveLate!: (unlisten: () => void) => void;
    const late = new Promise<() => void>((resolve) => { resolveLate = resolve; });
    const unlisten = vi.fn();
    bus.api.onSettingsChanged.mockReturnValueOnce(late as never);
    bus.api.onModelDownload.mockReturnValueOnce(Promise.resolve(unlisten) as never);
    const { unmount } = render(<App />);
    await waitFor(() => expect(bus.api.onModelDownload).toHaveBeenCalled());
    await act(async () => { await Promise.resolve(); });
    unmount();
    expect(unlisten).toHaveBeenCalledTimes(1);
    resolveLate(unlisten);
    await waitFor(() => expect(unlisten).toHaveBeenCalledTimes(2));
  });

  it("renders the overlay app with bottom-center toasts for overlay windows", async () => {
    windowState.label = "overlay-secondary";
    render(<App />);
    expect(await screen.findByTestId("overlay-app")).toBeInTheDocument();
    expect(screen.queryByTestId("main-shell")).not.toBeInTheDocument();
    expect(screen.getByTestId("toaster")).toHaveAttribute("data-position", "bottom-center");
    expect(toasterProps.current?.toastOptions).toBeUndefined();
  });
});
