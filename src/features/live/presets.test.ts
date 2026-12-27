import { describe, expect, it } from "vitest";
import { makeSettings } from "@/test/fixtures";
import type { ScenePreset } from "@/types";
import { activePresetId } from "./presets";

describe("activePresetId", () => {
  it("matches the default settings to the builtin video preset", () => {
    expect(activePresetId(makeSettings())).toBe("video");
  });

  it("matches by all five fields", () => {
    const settings = makeSettings();
    settings.overlay.stylePreset = "minimal";
    expect(activePresetId(settings)).toBe("gaming");

    settings.audio.source = "mix";
    expect(activePresetId(settings)).toBe("");
  });

  it("returns empty string when no preset matches any field", () => {
    const base = makeSettings();
    expect(activePresetId({ ...base, translation: { ...base.translation, targetLanguage: "ja" } })).toBe("");
    expect(activePresetId({ ...base, asr: { ...base.asr, provider: "openai" } })).toBe("");
    expect(activePresetId({ ...base, translation: { ...base.translation, provider: "deepl" } })).toBe("");
    expect(activePresetId({ ...base, overlay: { ...base.overlay, stylePreset: "cinema" } })).toBe("");
  });

  it("uses custom presets from general.presets", () => {
    const base = makeSettings();
    const custom: ScenePreset = {
      id: "study",
      name: "学习",
      audioSource: "microphone",
      asrProvider: "sherpa",
      translationProvider: "llm",
      targetLanguage: "en",
      overlayStyle: "cinema",
      builtin: false,
      glossaryProfileId: "",
      fallbackProviders: [],
      diarizationEnabled: false,
      llmDomainPreset: "general",
      showOverlay: true,
      snapPosition: "none",
      audioDeviceId: null,
      audioMicDeviceId: null,
      audioProcessNames: [],
      noiseSuppression: null,
      autoGain: null,
      echoCancel: null,
      silenceMs: null,
      maxSegmentMs: null,
      sourceLanguage: null,
      asrModelPath: null,
      asrUseGpu: null,
      sherpaModelDir: null,
      overlayFontSize: null,
      overlayOpacity: null,
      overlayShowOriginal: null,
      overlayShowTranslation: null,
      overlayFontFamily: null,
    };
    const settings = makeSettings({
      general: { ...base.general, presets: [custom] },
      audio: { ...base.audio, source: "microphone" },
      asr: { ...base.asr, provider: "sherpa" },
      translation: { ...base.translation, provider: "llm", targetLanguage: "en" },
      overlay: { ...base.overlay, stylePreset: "cinema" },
    });
    expect(activePresetId(settings)).toBe("study");
    expect(activePresetId(makeSettings({ general: { ...base.general, presets: [] } }))).toBe("");
  });
});
