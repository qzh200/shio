import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  dataStats,
  checkUpdate,
  exportDiagnostics,
  installUpdate,
  openLogsDir,
  runtimeStats,
  setHistoryEncryption,
  shortcutStatus,
  UPDATE_INFO_QUERY_KEY,
} from "./app";
import {
  backupData,
  clearHistory,
  deleteSegment,
  deleteSession,
  endOpenSession,
  exportLibrary,
  exportSession,
  lastOpenSession,
  listSessionsPage,
  pruneHistory,
  renameSession,
  restoreBackup,
  retranslateSegment,
  retranslateSession,
  searchHistory,
  sessionAudioPath,
  sessionDiagnostics,
  sessionSegments,
  setSessionFavorite,
  usageStats,
} from "./history";
import {
  cycleScenePreset,
  cycleTargetLanguage,
  hideOverlay,
  notifyUser,
  resetOverlayPosition,
  setOverlayClickThrough,
  setOverlayPreset,
  showMainWindow,
  showOverlay,
  toggleOverlay,
  toggleOverlayShowOriginal,
  toggleOverlayShowTranslation,
} from "./overlay";
import {
  benchmarkAsr,
  clearTranslationCache,
  deleteSpeechModel,
  detectDocker,
  downloadSpeechModel,
  engineReadiness,
  exportGlossary,
  importGlossary,
  listSpeechModels,
} from "./providers";
import {
  appInfo,
  applyScenePreset,
  getPipelineState,
  listAudioDevices,
  listAudioProcesses,
  openDataDir,
  pauseSession,
  resumeSession,
  startSession,
  stopSession,
  testAsr,
  testTranslation,
  toggleMicMute,
} from "./session";
import {
  clearApiKey,
  getSettings,
  patchSettings,
  resetSettings,
  resetSettingsSection,
  secretStatus,
} from "./settings";

const invoke = vi.hoisted(() => vi.fn());

vi.mock("@tauri-apps/api/core", () => ({ invoke }));

beforeEach(() => {
  invoke.mockReset();
  invoke.mockResolvedValue(undefined);
});

describe("history api", () => {
  it("passes camelCase args for session and segment commands", async () => {
    await listSessionsPage(50, 100);
    expect(invoke).toHaveBeenLastCalledWith("list_sessions_page", { limit: 50, offset: 100 });
    await sessionSegments(7);
    expect(invoke).toHaveBeenLastCalledWith("session_segments", { sessionId: 7 });
    await sessionSegments(7, 200, 400);
    expect(invoke).toHaveBeenLastCalledWith("session_segments", { sessionId: 7, limit: 200, offset: 400 });
    await sessionSegments(7, 200);
    expect(invoke).toHaveBeenLastCalledWith("session_segments", { sessionId: 7, limit: 200, offset: 0 });
    await retranslateSegment(12);
    expect(invoke).toHaveBeenLastCalledWith("retranslate_segment", { segmentId: 12 });
    await retranslateSession(3, true);
    expect(invoke).toHaveBeenLastCalledWith("retranslate_session", { sessionId: 3, onlyFailed: true });
    await deleteSession(3);
    expect(invoke).toHaveBeenLastCalledWith("delete_session", { sessionId: 3 });
    await clearHistory();
    expect(invoke).toHaveBeenLastCalledWith("clear_history");
    await deleteSegment(12);
    expect(invoke).toHaveBeenLastCalledWith("delete_segment", { segmentId: 12 });
  });

  it("passes args for rename, export, favorite and search", async () => {
    await searchHistory("hello");
    expect(invoke).toHaveBeenLastCalledWith("search_history", { query: "hello" });
    await renameSession(4, "产品晨会");
    expect(invoke).toHaveBeenLastCalledWith("rename_session", { sessionId: 4, title: "产品晨会" });
    await renameSession(4, null);
    expect(invoke).toHaveBeenLastCalledWith("rename_session", { sessionId: 4, title: null });
    await exportSession(5, "srt");
    expect(invoke).toHaveBeenLastCalledWith("export_session", { sessionId: 5, format: "srt" });
    await exportLibrary("md");
    expect(invoke).toHaveBeenLastCalledWith("export_library", { format: "md" });
    await setSessionFavorite(5, true);
    expect(invoke).toHaveBeenLastCalledWith("set_session_favorite", { sessionId: 5, favorite: true });
  });

  it("passes args for stats, diagnostics, backup and open-session commands", async () => {
    await usageStats(30);
    expect(invoke).toHaveBeenLastCalledWith("usage_stats", { days: 30 });
    await sessionDiagnostics(8);
    expect(invoke).toHaveBeenLastCalledWith("session_diagnostics", { sessionId: 8 });
    await pruneHistory();
    expect(invoke).toHaveBeenLastCalledWith("prune_history");
    await backupData();
    expect(invoke).toHaveBeenLastCalledWith("backup_data");
    await restoreBackup();
    expect(invoke).toHaveBeenLastCalledWith("restore_backup");
    await sessionAudioPath(8);
    expect(invoke).toHaveBeenLastCalledWith("session_audio_path", { sessionId: 8 });
    await lastOpenSession();
    expect(invoke).toHaveBeenLastCalledWith("last_open_session");
    await endOpenSession();
    expect(invoke).toHaveBeenLastCalledWith("end_open_session");
  });
});

describe("settings api", () => {
  it("follows the backend contract", async () => {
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
    await setHistoryEncryption(true);
    expect(invoke).toHaveBeenLastCalledWith("set_history_encryption", { enabled: true });
  });
});

describe("session api", () => {
  it("passes camelCase args and defaults", async () => {
    await startSession();
    expect(invoke).toHaveBeenLastCalledWith("start_session", { resume: false });
    await startSession(true);
    expect(invoke).toHaveBeenLastCalledWith("start_session", { resume: true });
    await stopSession();
    expect(invoke).toHaveBeenLastCalledWith("stop_session");
    await getPipelineState();
    expect(invoke).toHaveBeenLastCalledWith("pipeline_state");
    await pauseSession();
    expect(invoke).toHaveBeenLastCalledWith("pause_session");
    await resumeSession();
    expect(invoke).toHaveBeenLastCalledWith("resume_session");
    await listAudioDevices("mix");
    expect(invoke).toHaveBeenLastCalledWith("list_audio_devices", { kind: "mix" });
    await listAudioProcesses();
    expect(invoke).toHaveBeenLastCalledWith("list_audio_processes");
    await applyScenePreset("gaming");
    expect(invoke).toHaveBeenLastCalledWith("apply_scene_preset", { id: "gaming" });
    await toggleMicMute();
    expect(invoke).toHaveBeenLastCalledWith("toggle_mic_mute");
  });

  it("passes optional settings for test commands", async () => {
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
    await openDataDir();
    expect(invoke).toHaveBeenLastCalledWith("open_data_dir");
  });
});

describe("overlay api", () => {
  it("passes args and no-arg commands", async () => {
    await showOverlay();
    expect(invoke).toHaveBeenLastCalledWith("show_overlay");
    await hideOverlay();
    expect(invoke).toHaveBeenLastCalledWith("hide_overlay");
    await toggleOverlay();
    expect(invoke).toHaveBeenLastCalledWith("toggle_overlay");
    await showMainWindow();
    expect(invoke).toHaveBeenLastCalledWith("show_main_window");
    await setOverlayClickThrough(true);
    expect(invoke).toHaveBeenLastCalledWith("set_overlay_click_through", { enabled: true });
    await resetOverlayPosition();
    expect(invoke).toHaveBeenLastCalledWith("reset_overlay_position");
    await setOverlayPreset("top-center");
    expect(invoke).toHaveBeenLastCalledWith("set_overlay_preset", { preset: "top-center" });
    await toggleOverlayShowOriginal();
    expect(invoke).toHaveBeenLastCalledWith("toggle_overlay_show_original");
    await toggleOverlayShowTranslation();
    expect(invoke).toHaveBeenLastCalledWith("toggle_overlay_show_translation");
    await notifyUser("标题", "正文");
    expect(invoke).toHaveBeenLastCalledWith("notify_user", { title: "标题", body: "正文" });
    await cycleTargetLanguage();
    expect(invoke).toHaveBeenLastCalledWith("cycle_target_language");
    await cycleScenePreset();
    expect(invoke).toHaveBeenLastCalledWith("cycle_scene_preset");
  });
});

describe("providers api", () => {
  it("passes args for speech model, glossary and cache commands", async () => {
    await listSpeechModels();
    expect(invoke).toHaveBeenLastCalledWith("list_speech_models");
    await downloadSpeechModel("base");
    expect(invoke).toHaveBeenLastCalledWith("download_speech_model", { id: "base" });
    await downloadSpeechModel("base", "mirror");
    expect(invoke).toHaveBeenLastCalledWith("download_speech_model", { id: "base", source: "mirror" });
    await deleteSpeechModel("tiny");
    expect(invoke).toHaveBeenLastCalledWith("delete_speech_model", { id: "tiny" });
    await benchmarkAsr();
    expect(invoke).toHaveBeenLastCalledWith("benchmark_asr");
    await benchmarkAsr("base");
    expect(invoke).toHaveBeenLastCalledWith("benchmark_asr", { modelId: "base" });
    await engineReadiness();
    expect(invoke).toHaveBeenLastCalledWith("engine_readiness");
    const draft = { general: { theme: "dark" } } as never;
    await engineReadiness(draft);
    expect(invoke).toHaveBeenLastCalledWith("engine_readiness", { settings: draft });
    await importGlossary();
    expect(invoke).toHaveBeenLastCalledWith("import_glossary");
    const profiles = [{ id: "p1", name: "术语", content: "a=>b" }];
    await exportGlossary(profiles);
    expect(invoke).toHaveBeenLastCalledWith("export_glossary", { profiles });
    await clearTranslationCache();
    expect(invoke).toHaveBeenLastCalledWith("clear_translation_cache");
    await detectDocker();
    expect(invoke).toHaveBeenLastCalledWith("detect_docker");
  });
});

describe("app api", () => {
  it("follows the backend contract", async () => {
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
    await runtimeStats();
    expect(invoke).toHaveBeenLastCalledWith("runtime_stats");
    await openLogsDir();
    expect(invoke).toHaveBeenLastCalledWith("open_logs_dir");
    expect(UPDATE_INFO_QUERY_KEY).toEqual(["update-info"]);
  });
});
