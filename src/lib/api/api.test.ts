import { invoke } from "@tauri-apps/api/core";
import { vi } from "vitest";
import {
  deleteSegment,
  deleteSession,
  exportSession,
  renameSession,
  retranslateSegment,
  searchHistory,
  sessionSegments,
  setSessionFavorite,
} from "./history";
import {
  checkUpdate,
  dataStats,
  exportDiagnostics,
  installUpdate,
  openLogsDir,
  shortcutStatus,
} from "./app";
import {
  resetOverlayPosition,
  setOverlayClickThrough,
  setOverlayPreset,
  toggleOverlayShowOriginal,
} from "./overlay";
import {
  deleteWhisperModel,
  downloadWhisperModel,
  engineReadiness,
  listWhisperModels,
} from "./providers";
import {
  appInfo,
  getPipelineState,
  openDataDir,
  pauseSession,
  resumeSession,
  startSession,
  stopSession,
  testAsr,
  testTranslation,
} from "./session";
import {
  clearApiKey,
  getSettings,
  patchSettings,
  resetSettings,
  resetSettingsSection,
  secretStatus,
} from "./settings";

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
  await sessionSegments(7, 200, 400);
  expect(invoke).toHaveBeenLastCalledWith("session_segments", { sessionId: 7, limit: 200, offset: 400 });
  await retranslateSegment(12);
  expect(invoke).toHaveBeenLastCalledWith("retranslate_segment", { segmentId: 12 });
});

test("settings commands follow the backend contract", async () => {
  await getSettings();
  expect(invoke).toHaveBeenLastCalledWith("get_settings");
  const patch = { general: { theme: "dark" } };
  await patchSettings(patch as never);
  expect(invoke).toHaveBeenLastCalledWith("patch_settings", { patch });
  await resetSettings();
  expect(invoke).toHaveBeenLastCalledWith("reset_settings");
  await resetSettingsSection("appearance");
  expect(invoke).toHaveBeenLastCalledWith("reset_settings_section", { section: "appearance" });
  await secretStatus();
  expect(invoke).toHaveBeenLastCalledWith("secret_status");
  await clearApiKey("translationDeepl");
  expect(invoke).toHaveBeenLastCalledWith("clear_api_key", { field: "translationDeepl" });
});

test("session commands pass camelCase args and no args", async () => {
  await startSession();
  expect(invoke).toHaveBeenLastCalledWith("start_session");
  await stopSession();
  expect(invoke).toHaveBeenLastCalledWith("stop_session");
  await getPipelineState();
  expect(invoke).toHaveBeenLastCalledWith("pipeline_state");
  await pauseSession();
  expect(invoke).toHaveBeenLastCalledWith("pause_session");
  await resumeSession();
  expect(invoke).toHaveBeenLastCalledWith("resume_session");
  await testAsr();
  expect(invoke).toHaveBeenLastCalledWith("test_asr");
  const draft = { general: { theme: "dark" } } as never;
  await testAsr(draft);
  expect(invoke).toHaveBeenLastCalledWith("test_asr", { settings: draft });
  await testTranslation("hello");
  expect(invoke).toHaveBeenLastCalledWith("test_translation", { text: "hello" });
  await testTranslation("hello", draft);
  expect(invoke).toHaveBeenLastCalledWith("test_translation", { text: "hello", settings: draft });
  await appInfo();
  expect(invoke).toHaveBeenLastCalledWith("app_info");
});

test("overlay and whisper commands pass camelCase args", async () => {
  await setOverlayClickThrough(true);
  expect(invoke).toHaveBeenLastCalledWith("set_overlay_click_through", { enabled: true });
  await resetOverlayPosition();
  expect(invoke).toHaveBeenLastCalledWith("reset_overlay_position");
  await setOverlayPreset("top-center");
  expect(invoke).toHaveBeenLastCalledWith("set_overlay_preset", { preset: "top-center" });
  await toggleOverlayShowOriginal();
  expect(invoke).toHaveBeenLastCalledWith("toggle_overlay_show_original");
  await listWhisperModels();
  expect(invoke).toHaveBeenLastCalledWith("list_whisper_models");
  await deleteWhisperModel("tiny");
  expect(invoke).toHaveBeenLastCalledWith("delete_whisper_model", { name: "tiny" });
  await downloadWhisperModel("base", "mirror");
  expect(invoke).toHaveBeenLastCalledWith("download_whisper_model", {
    name: "base",
    source: "mirror",
  });
  await engineReadiness();
  expect(invoke).toHaveBeenLastCalledWith("engine_readiness");
  const draft = { general: { theme: "dark" } } as never;
  await engineReadiness(draft);
  expect(invoke).toHaveBeenLastCalledWith("engine_readiness", { settings: draft });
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
  await setSessionFavorite(5, true);
  expect(invoke).toHaveBeenLastCalledWith("set_session_favorite", { sessionId: 5, favorite: true });
  await deleteSegment(12);
  expect(invoke).toHaveBeenLastCalledWith("delete_segment", { segmentId: 12 });
});

test("openDataDir invokes the backend opener", async () => {
  await openDataDir();
  expect(invoke).toHaveBeenLastCalledWith("open_data_dir");
});

test("app-level commands follow the backend contract", async () => {
  await shortcutStatus();
  expect(invoke).toHaveBeenLastCalledWith("shortcut_status");
  await checkUpdate();
  expect(invoke).toHaveBeenLastCalledWith("check_update");
  await installUpdate();
  expect(invoke).toHaveBeenLastCalledWith("install_update");
  await exportDiagnostics();
  expect(invoke).toHaveBeenLastCalledWith("export_diagnostics");
  await dataStats();
  expect(invoke).toHaveBeenLastCalledWith("data_stats");
  await openLogsDir();
  expect(invoke).toHaveBeenLastCalledWith("open_logs_dir");
});
