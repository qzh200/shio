//! 前端 TypeScript 类型导出（ts-rs）。
//!
//! 运行 `pnpm types:gen`（即 `cargo test --lib export_bindings`）会清空并重新生成
//! `src/types/generated/*.ts` 与桶文件 `index.ts`。
//! 输出目录与大整数映射由 `.cargo/config.toml` 的 `TS_RS_EXPORT_DIR` / `TS_RS_LARGE_INT` 控制。
#[cfg(test)]
mod tests {
    use crate::audio::{AudioDeviceInfo, AudioProcessInfo};
    use crate::commands::{
        ApiKeyField, AppInfo, AsrTestOutput, DataStats, EngineReadiness, OverlayPreset, ReadinessIssue, ReadinessItem, SecretStatus,
        SettingsResetSection, TranslationTestOutput, UpdateInfo,
    };
    use crate::domain::model::{BenchmarkResult, ModelFileSpec, ModelRecommendation, SpeechModelKind, SpeechModelSpec, SpeechModelStatus};
    use crate::domain::settings::Settings;
    use crate::domain::stats::{
        AudioCaptureTestResult, DailyUsage, ExportVariant, GlossaryCandidate, HistoryFilter, MediaImportTask, MediaProgressPayload, ProviderStatus,
        ProviderUsage, RuntimeStatsSnapshot, SessionDiagnostics, SessionPage, SummaryResult, SyncConflict, SyncResult, TranslationMemoryEntry,
        UsageDay, UsageReport, UsageStats, VoiceprintInfo, WebOverlayInfo,
    };
    use crate::domain::subtitle::{Bookmark, InterimSubtitle, PipelinePhase, PipelineState, SessionSearchResult, SessionSummary, SubtitleSegment};
    use crate::frontend_events::{
        AudioLevelPayload, ModelDownloadPayload, OverlayPinPayload, PipelineDroppedPayload, PipelineErrorPayload,
        PresetAutoSwitchedPayload, RetranslateProgressPayload, UpdateProgressPayload,
    };
    use crate::shortcuts::ShortcutRegistration;
    use crate::storage::history_store::ExportFormat;
    use std::path::Path;
    use ts_rs::{Config, TS};

    fn export<T: TS + 'static>(cfg: &Config) {
        T::export_all(cfg).unwrap_or_else(|err| panic!("导出 {} 失败：{err}", std::any::type_name::<T>()));
    }

    /// 清空旧的生成文件，避免已删除的 Rust 类型残留。
    fn clear_generated(dir: &Path) {
        if !dir.exists() {
            return;
        }
        for entry in std::fs::read_dir(dir).expect("读取类型生成目录失败") {
            let path = entry.expect("读取生成文件条目失败").path();
            if path.extension().and_then(|ext| ext.to_str()) == Some("ts") {
                std::fs::remove_file(&path).unwrap_or_else(|err| panic!("删除旧生成文件 {} 失败：{err}", path.display()));
            }
        }
    }

    #[test]
    fn export_bindings() {
        let cfg = Config::from_env();
        clear_generated(cfg.out_dir());

        // 设置模型（export_all 会递归导出全部依赖类型）。
        export::<Settings>(&cfg);

        // 字幕、会话与管线状态。
        export::<SubtitleSegment>(&cfg);
        export::<SessionSummary>(&cfg);
        export::<InterimSubtitle>(&cfg);
        export::<Bookmark>(&cfg);
        export::<SessionSearchResult>(&cfg);
        export::<PipelineState>(&cfg);
        export::<PipelinePhase>(&cfg);

        // 语音模型目录。
        export::<SpeechModelKind>(&cfg);
        export::<ModelFileSpec>(&cfg);
        export::<SpeechModelSpec>(&cfg);
        export::<SpeechModelStatus>(&cfg);
        export::<BenchmarkResult>(&cfg);
        export::<ModelRecommendation>(&cfg);

        // 历史、统计与同步。
        export::<SessionPage>(&cfg);
        export::<DailyUsage>(&cfg);
        export::<UsageStats>(&cfg);
        export::<SessionDiagnostics>(&cfg);
        export::<RuntimeStatsSnapshot>(&cfg);
        export::<HistoryFilter>(&cfg);
        export::<ExportVariant>(&cfg);
        export::<GlossaryCandidate>(&cfg);
        export::<VoiceprintInfo>(&cfg);
        export::<SummaryResult>(&cfg);
        export::<ProviderUsage>(&cfg);
        export::<UsageDay>(&cfg);
        export::<UsageReport>(&cfg);
        export::<MediaImportTask>(&cfg);
        export::<MediaProgressPayload>(&cfg);
        export::<SyncResult>(&cfg);
        export::<SyncConflict>(&cfg);
        export::<TranslationMemoryEntry>(&cfg);
        export::<AudioCaptureTestResult>(&cfg);
        export::<WebOverlayInfo>(&cfg);
        export::<ProviderStatus>(&cfg);

        // 前端事件负载。
        export::<PipelineDroppedPayload>(&cfg);
        export::<RetranslateProgressPayload>(&cfg);
        export::<PipelineErrorPayload>(&cfg);
        export::<AudioLevelPayload>(&cfg);
        export::<ModelDownloadPayload>(&cfg);
        export::<UpdateProgressPayload>(&cfg);
        export::<PresetAutoSwitchedPayload>(&cfg);
        export::<OverlayPinPayload>(&cfg);

        // 命令输入输出与设置元数据。
        export::<ReadinessItem>(&cfg);
        export::<ReadinessIssue>(&cfg);
        export::<EngineReadiness>(&cfg);
        export::<DataStats>(&cfg);
        export::<AppInfo>(&cfg);
        export::<AsrTestOutput>(&cfg);
        export::<TranslationTestOutput>(&cfg);
        export::<SecretStatus>(&cfg);
        export::<ApiKeyField>(&cfg);
        export::<SettingsResetSection>(&cfg);
        export::<UpdateInfo>(&cfg);
        export::<AudioDeviceInfo>(&cfg);
        export::<AudioProcessInfo>(&cfg);
        export::<ShortcutRegistration>(&cfg);
        export::<OverlayPreset>(&cfg);
        export::<ExportFormat>(&cfg);

        // 关键契约文件必须存在，防止导出静默失效。
        for expected in ["Settings.ts", "SubtitleSegment.ts", "PipelineState.ts", "ExportFormat.ts", "OverlayPreset.ts"] {
            let path = cfg.out_dir().join(expected);
            assert!(path.is_file(), "缺少生成文件：{}", path.display());
        }

        write_barrel(cfg.out_dir());
    }

    /// 生成桶文件 `index.ts`：让直接运行 `cargo test` 也能保持生成目录完整一致。
    fn write_barrel(dir: &Path) {
        let mut names: Vec<String> = std::fs::read_dir(dir)
            .expect("读取类型生成目录失败")
            .filter_map(|entry| {
                let name = entry.ok()?.file_name().into_string().ok()?;
                (name.ends_with(".ts") && name != "index.ts").then(|| name.trim_end_matches(".ts").to_string())
            })
            .collect();
        names.sort();
        let mut barrel = String::from("// This file was generated by ts-rs export_bindings (pnpm types:gen). Do not edit this file manually.\n");
        for name in &names {
            barrel.push_str(&format!("export type {{ {name} }} from \"./{name}\";\n"));
        }
        std::fs::write(dir.join("index.ts"), barrel).expect("写入类型桶文件失败");
    }
}
