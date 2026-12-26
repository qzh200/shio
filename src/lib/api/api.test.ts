import { invoke } from "@tauri-apps/api/core";
import { vi } from "vitest";
import { deleteSession, exportSession, renameSession, searchHistory, sessionSegments } from "./history";
import { resetOverlayPosition, setOverlayClickThrough } from "./overlay";
import { deleteWhisperModel, engineReadiness, listWhisperModels } from "./providers";
import {
  appInfo,
  getPipelineState,
  openDataDir,
  startSession,
  stopSession,
  testAsr,
  testTranslation,
} from "./session";
import { getSettings, resetSettings, saveSettings } from "./settings";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

beforeEach(() => {
  vi.mocked(invoke).mockReset();
  vi.mocked(invoke).mockResolvedValue(undefined);
});

test("deleteSession invokes command with camelCase args", async () => {
  await deleteSession(3);
  expect(invoke).toHaveBeenCalledWith("delete_session", { sessionId: 3 });
});

test("session lookup commands pass sessionId", async () => {
  await sessionSegments(7);
  expect(invoke).toHaveBeenCalledWith("session_segments", { sessionId: 7 });
});

test("settings commands follow the backend contract", async () => {
  await getSettings();
  expect(invoke).toHaveBeenLastCalledWith("get_settings");
  await resetSettings();
  expect(invoke).toHaveBeenLastCalledWith("reset_settings");
  const settings = { general: { theme: "dark" } };
  await saveSettings(settings as never);
  expect(invoke).toHaveBeenLastCalledWith("save_settings", { settings });
});

test("session commands pass camelCase args and no args", async () => {
  await startSession();
  expect(invoke).toHaveBeenLastCalledWith("start_session");
  await stopSession();
  expect(invoke).toHaveBeenLastCalledWith("stop_session");
  await getPipelineState();
  expect(invoke).toHaveBeenLastCalledWith("pipeline_state");
  await testAsr();
  expect(invoke).toHaveBeenLastCalledWith("test_asr");
  await testTranslation("hello");
  expect(invoke).toHaveBeenLastCalledWith("test_translation", { text: "hello" });
  await appInfo();
  expect(invoke).toHaveBeenLastCalledWith("app_info");
});

test("overlay and whisper commands pass camelCase args", async () => {
  await setOverlayClickThrough(true);
  expect(invoke).toHaveBeenLastCalledWith("set_overlay_click_through", { enabled: true });
  await resetOverlayPosition();
  expect(invoke).toHaveBeenLastCalledWith("reset_overlay_position");
  await listWhisperModels();
  expect(invoke).toHaveBeenLastCalledWith("list_whisper_models");
  await deleteWhisperModel("tiny");
  expect(invoke).toHaveBeenLastCalledWith("delete_whisper_model", { name: "tiny" });
  await engineReadiness();
  expect(invoke).toHaveBeenLastCalledWith("engine_readiness");
});

test("history search, rename and export follow the backend contract", async () => {
  await searchHistory("hello");
  expect(invoke).toHaveBeenLastCalledWith("search_history", { query: "hello" });
  await renameSession(4, "产品晨会");
  expect(invoke).toHaveBeenLastCalledWith("rename_session", { sessionId: 4, title: "产品晨会" });
  await renameSession(4, null);
  expect(invoke).toHaveBeenLastCalledWith("rename_session", { sessionId: 4, title: null });
  await exportSession(5, "srt");
  expect(invoke).toHaveBeenLastCalledWith("export_session", { sessionId: 5, format: "srt" });
});

test("openDataDir invokes the backend opener", async () => {
  await openDataDir();
  expect(invoke).toHaveBeenLastCalledWith("open_data_dir");
});
