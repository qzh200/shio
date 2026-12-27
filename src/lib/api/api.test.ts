import { beforeEach, describe, expect, it, vi } from "vitest";
import * as app from "./app"; import * as history from "./history"; import * as overlay from "./overlay";
import * as providers from "./providers"; import * as session from "./session"; import * as settings from "./settings";
const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
beforeEach(() => { invoke.mockReset(); invoke.mockResolvedValue(undefined); });
type Call = [() => Promise<unknown>, string, unknown?];
const draft = { general: { theme: "dark" } } as never; const patch = { general: { theme: "dark" } }; const profiles = [{ id: "p1", name: "术语", content: "a=>b" }];
const CALLS: Call[] = [
  [() => history.listSessionsPage(50, 100), "list_sessions_page", { limit: 50, offset: 100 }], [() => history.sessionSegments(7), "session_segments", { sessionId: 7 }], [() => history.sessionSegments(7, 200, 400), "session_segments", { sessionId: 7, limit: 200, offset: 400 }], [() => history.sessionSegments(7, 200), "session_segments", { sessionId: 7, limit: 200, offset: 0 }], [() => history.retranslateSegment(12), "retranslate_segment", { segmentId: 12 }],
  [() => history.retranslateSession(3, true), "retranslate_session", { sessionId: 3, onlyFailed: true }], [() => history.deleteSession(3), "delete_session", { sessionId: 3 }], [() => history.clearHistory(), "clear_history"], [() => history.deleteSegment(12), "delete_segment", { segmentId: 12 }], [() => history.searchHistory("hello"), "search_history", { query: "hello" }],
  [() => history.renameSession(4, "产品晨会"), "rename_session", { sessionId: 4, title: "产品晨会" }], [() => history.renameSession(4, null), "rename_session", { sessionId: 4, title: null }], [() => history.exportSession(5, "srt"), "export_session", { sessionId: 5, format: "srt" }], [() => history.exportLibrary("md"), "export_library", { format: "md" }], [() => history.setSessionFavorite(5, true), "set_session_favorite", { sessionId: 5, favorite: true }],
  [() => history.usageStats(30), "usage_stats", { days: 30 }], [() => history.sessionDiagnostics(8), "session_diagnostics", { sessionId: 8 }], [() => history.pruneHistory(), "prune_history"], [() => history.backupData(), "backup_data"], [() => history.restoreBackup(), "restore_backup"],
  [() => history.sessionAudioPath(8), "session_audio_path", { sessionId: 8 }], [() => history.lastOpenSession(), "last_open_session"], [() => history.endOpenSession(), "end_open_session"],
  [() => settings.getSettings(), "get_settings"], [() => settings.patchSettings(patch as never), "patch_settings", { patch }], [() => settings.resetSettings(), "reset_settings"], [() => settings.resetSettingsSection("appearance"), "reset_settings_section", { section: "appearance" }], [() => settings.secretStatus(), "secret_status"],
  [() => settings.clearApiKey("translationDeepl"), "clear_api_key", { field: "translationDeepl" }], [() => app.setHistoryEncryption(true), "set_history_encryption", { enabled: true }],
  [() => session.startSession(), "start_session", { resume: false }], [() => session.startSession(true), "start_session", { resume: true }], [() => session.stopSession(), "stop_session"], [() => session.getPipelineState(), "pipeline_state"], [() => session.pauseSession(), "pause_session"],
  [() => session.resumeSession(), "resume_session"], [() => session.listAudioDevices("mix"), "list_audio_devices", { kind: "mix" }], [() => session.listAudioProcesses(), "list_audio_processes"], [() => session.applyScenePreset("gaming"), "apply_scene_preset", { id: "gaming" }], [() => session.toggleMicMute(), "toggle_mic_mute"],
  [() => session.testAsr(), "test_asr"], [() => session.testAsr(draft), "test_asr", { settings: draft }], [() => session.testTranslation("hello"), "test_translation", { text: "hello" }], [() => session.testTranslation("hello", draft), "test_translation", { text: "hello", settings: draft }], [() => session.appInfo(), "app_info"],
  [() => session.openDataDir(), "open_data_dir"], [() => overlay.showOverlay(), "show_overlay"], [() => overlay.hideOverlay(), "hide_overlay"], [() => overlay.toggleOverlay(), "toggle_overlay"], [() => overlay.showMainWindow(), "show_main_window"],
  [() => overlay.setOverlayClickThrough(true), "set_overlay_click_through", { enabled: true }], [() => overlay.resetOverlayPosition(), "reset_overlay_position"], [() => overlay.toggleOverlayShowOriginal(), "toggle_overlay_show_original"], [() => overlay.toggleOverlayShowTranslation(), "toggle_overlay_show_translation"], [() => overlay.notifyUser("标题", "正文"), "notify_user", { title: "标题", body: "正文" }],
  [() => overlay.cycleTargetLanguage(), "cycle_target_language"], [() => providers.listSpeechModels(), "list_speech_models"], [() => providers.downloadSpeechModel("base"), "download_speech_model", { id: "base" }], [() => providers.downloadSpeechModel("base", "mirror"), "download_speech_model", { id: "base", source: "mirror" }], [() => providers.deleteSpeechModel("tiny"), "delete_speech_model", { id: "tiny" }],
  [() => providers.engineReadiness(), "engine_readiness"], [() => providers.engineReadiness(draft), "engine_readiness", { settings: draft }], [() => providers.importGlossary(), "import_glossary"], [() => providers.exportGlossary(profiles), "export_glossary", { profiles }], [() => providers.clearTranslationCache(), "clear_translation_cache"],
  [() => providers.detectDocker(), "detect_docker"], [() => app.shortcutStatus(), "shortcut_status"], [() => app.checkUpdate(), "check_update"], [() => app.installUpdate(), "install_update"], [() => app.exportDiagnostics(), "export_diagnostics"],
  [() => app.dataStats(), "data_stats"], [() => app.runtimeStats(), "runtime_stats"], [() => app.openLogsDir(), "open_logs_dir"],
];
describe("api contract", () => {
  it("forwards exact command names and camelCase args", async () => {
    for (const [call, command, args] of CALLS) {
      await call();
      if (args === undefined) expect(invoke).toHaveBeenLastCalledWith(command);
      else expect(invoke).toHaveBeenLastCalledWith(command, args);
    }
    expect(app.UPDATE_INFO_QUERY_KEY).toEqual(["update-info"]);
  });
});
