import { beforeEach, describe, expect, it, vi } from "vitest";
import * as app from "./app"; import * as history from "./history"; import * as overlay from "./overlay";
import * as providers from "./providers"; import * as session from "./session"; import * as sync from "./sync"; import * as settings from "./settings";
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
  [() => session.openDataDir(), "open_data_dir"], [() => overlay.showOverlay(), "show_overlay"], [() => overlay.hideOverlay(), "hide_overlay"], [() => overlay.toggleOverlay(), "toggle_overlay"], [() => overlay.getOverlayVisible(), "get_overlay_visible"], [() => overlay.showMainWindow(), "show_main_window"],
  [() => overlay.setOverlayClickThrough(true), "set_overlay_click_through", { enabled: true }], [() => overlay.resetOverlayPosition(), "reset_overlay_position"], [() => overlay.toggleOverlayShowOriginal(), "toggle_overlay_show_original"], [() => overlay.toggleOverlayShowTranslation(), "toggle_overlay_show_translation"], [() => overlay.notifyUser("标题", "正文"), "notify_user", { title: "标题", body: "正文" }],
  [() => overlay.cycleTargetLanguage(), "cycle_target_language"], [() => providers.listSpeechModels(), "list_speech_models"], [() => providers.downloadSpeechModel("base"), "download_speech_model", { id: "base" }], [() => providers.downloadSpeechModel("base", "mirror"), "download_speech_model", { id: "base", source: "mirror" }], [() => providers.deleteSpeechModel("tiny"), "delete_speech_model", { id: "tiny" }],
  [() => providers.engineReadiness(), "engine_readiness"], [() => providers.engineReadiness(draft), "engine_readiness", { settings: draft }], [() => providers.importGlossary(), "import_glossary"], [() => providers.exportGlossary(profiles), "export_glossary", { profiles }], [() => providers.clearTranslationCache(), "clear_translation_cache"],
  [() => providers.detectDocker(), "detect_docker"], [() => app.shortcutStatus(), "shortcut_status"], [() => app.checkUpdate(), "check_update"], [() => app.installUpdate(), "install_update"], [() => app.exportDiagnostics(), "export_diagnostics"],
  [() => app.dataStats(), "data_stats"], [() => app.runtimeStats(), "runtime_stats"], [() => app.openLogsDir(), "open_logs_dir"],
  [() => app.resetRuntimeStats(), "reset_runtime_stats"], [() => app.pickDirectory(), "pick_directory"], [() => settings.exportPresets(), "export_presets"], [() => settings.importPresets(), "import_presets"],
  [() => history.listSessionsPage(10, 0, { tags: ["a"], from: null, to: null, language: null, speaker: null }), "list_sessions_page", { limit: 10, offset: 0, filter: { tags: ["a"], from: null, to: null, language: null, speaker: null } }],
  [() => history.retranslateSegments(1, [2, 3], true), "retranslate_segments", { sessionId: 1, segmentIds: [2, 3], force: true }], [() => history.cancelRetranslate(1), "cancel_retranslate", { sessionId: 1 }],
  [() => history.updateSegment(9, { original: "hi", translated: "嗨", translatedSecondary: "", translatedExtra: ["a"], speaker: "A" }), "update_segment", { segmentId: 9, original: "hi", translated: "嗨", translatedSecondary: "", translatedExtra: ["a"], speaker: "A" }],
  [() => history.exportSession(5, "srt", { variant: "translated", startMs: 1, endMs: 2 }), "export_session", { sessionId: 5, format: "srt", variant: "translated", startMs: 1, endMs: 2 }], [() => history.exportLibrary("md", "original"), "export_library", { format: "md", variant: "original" }],
  [() => history.deleteSessions([1, 2]), "delete_sessions", { ids: [1, 2] }], [() => history.deleteSegments([3]), "delete_segments", { ids: [3] }], [() => history.setSessionsTags([1], ["tag"]), "set_sessions_tags", { ids: [1], tags: ["tag"] }],
  [() => history.replaceInSession(1, "a", "b", "both"), "replace_in_session", { sessionId: 1, query: "a", replacement: "b", fields: "both" }], [() => history.updateSegmentSpeaker(3, "Alice"), "update_segment_speaker", { segmentId: 3, speaker: "Alice" }],
  [() => history.updateSegmentSpeaker(3, null), "update_segment_speaker", { segmentId: 3, speaker: null }], [() => history.exportSessions([1, 2], "srt"), "export_sessions", { ids: [1, 2], format: "srt" }], [() => history.exportSessions([1], "srt", "bilingual"), "export_sessions", { ids: [1], format: "srt", variant: "bilingual" }],
  [() => history.listTranslationMemory(), "list_translation_memory"], [() => history.deleteTranslationMemory(4), "delete_translation_memory", { id: 4 }], [() => history.clearTranslationMemory(), "clear_translation_memory"],
  [() => history.usageReport(30), "usage_report", { days: 30 }], [() => history.exportUsageReport("csv"), "export_usage_report", { format: "csv" }], [() => history.backupData("pass"), "backup_data", { passphrase: "pass" }],
  [() => history.restoreBackup("pass"), "restore_backup", { passphrase: "pass" }], [() => history.listTags(), "list_tags"], [() => history.setSessionTags(1, ["t"]), "set_session_tags", { sessionId: 1, tags: ["t"] }],
  [() => history.listBookmarks(1), "list_bookmarks", { sessionId: 1 }], [() => history.addBookmark(1, 100, "label"), "add_bookmark", { sessionId: 1, tsMs: 100, label: "label" }], [() => history.deleteBookmark(2), "delete_bookmark", { bookmarkId: 2 }],
  [() => history.renameSpeaker(1, "A", "B"), "rename_speaker", { sessionId: 1, from: "A", to: "B" }], [() => history.glossaryCandidates(), "glossary_candidates"], [() => history.glossaryCandidates(1), "glossary_candidates", { sessionId: 1 }],
  [() => history.glossaryCandidates(null, 20), "glossary_candidates", { limit: 20 }], [() => history.mergeSessions([1, 2]), "merge_sessions", { sessionIds: [1, 2] }], [() => history.mergeSessions([1], "合并"), "merge_sessions", { sessionIds: [1], title: "合并" }],
  [() => history.splitSession(1, 2), "split_session", { sessionId: 1, atSegmentId: 2 }], [() => history.importSubtitles("srt", "data"), "import_subtitles", { format: "srt", content: "data" }], [() => history.summarizeSession(1), "summarize_session", { sessionId: 1 }],
  [() => history.listVoiceprints(), "list_voiceprints"], [() => history.registerVoiceprint("Alice", 5), "register_voiceprint", { name: "Alice", segmentId: 5 }], [() => history.deleteVoiceprint(6), "delete_voiceprint", { id: 6 }],
  [() => providers.importSpeechModel(), "import_speech_model"], [() => providers.importSpeechModel("C:/m.bin"), "import_speech_model", { path: "C:/m.bin" }], [() => providers.recommendSpeechModel(), "recommend_speech_model"],
  [() => overlay.snapOverlay("top-right"), "snap_overlay", { slot: "top-right" }], [() => overlay.setOverlayWindowMode("split"), "set_overlay_window_mode", { mode: "split" }], [() => overlay.setOverlayPin(3), "set_overlay_pin", { segmentId: 3 }],
  [() => overlay.getOverlayPin(), "get_overlay_pin"], [() => overlay.getWebOverlayInfo(), "get_web_overlay_info"],
  [() => sync.syncExport("pass"), "sync_export", { passphrase: "pass" }], [() => sync.syncImport("pass"), "sync_import", { passphrase: "pass" }], [() => sync.syncNow(), "sync_now"], [() => sync.syncStatus(), "sync_status"], [() => sync.setSyncPassphrase("pass"), "set_sync_passphrase", { passphrase: "pass" }], [() => sync.setSyncPassphrase(null), "set_sync_passphrase", { passphrase: null }],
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
