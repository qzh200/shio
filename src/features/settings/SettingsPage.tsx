import { useState } from "react";
import { Info, LoaderCircle, RefreshCw, RotateCcw, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { toErrorMessage } from "@/lib/api/errors";
import { SETTINGS_SECTION_LABELS, type SettingsSectionId } from "@/lib/navigation";
import type { SettingsResetSection } from "@/types";
import { usePipeline } from "@/features/live/usePipeline";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { SettingsSection } from "@/components/settings/SettingsSection";
import { AboutDataSection } from "./sections/AboutDataSection";
import { AppearanceSection } from "./sections/AppearanceSection";
import { AsrSection } from "./sections/AsrSection";
import { AudioSection } from "./sections/AudioSection";
import { OverlaySection } from "./sections/OverlaySection";
import { ShortcutsSection } from "./sections/ShortcutsSection";
import { TranslationSection } from "./sections/TranslationSection";
import { useResetSettingsSection, useSettingsData } from "./useSettings";

const SECTION_DESCRIPTIONS: Record<SettingsSectionId, string> = {
  audio: "选择采集来源、输入设备与语音分段参数。",
  asr: "选择本地 Whisper 或 OpenAI 兼容识别服务。",
  translation: "配置翻译服务商、源语言与目标语言，并试译验证连接。",
  overlay: "调整悬浮字幕窗的外观与交互方式，修改后立即生效。",
  appearance: "设置外观主题、主窗口尺寸、关闭行为与开机启动。",
  shortcuts: "自定义全局快捷键，查看窗口内固定快捷键。",
  about: "查看应用信息与数据占用，检查更新、导出诊断信息或恢复默认设置。",
};

/** 会话进行中提示：即时生效项与下次会话生效项的区分。 */
export const RUNNING_NOTICE =
  "会话进行中：悬浮窗外观、主题与窗口尺寸立即生效，其余设置下次开始会话时生效";

function SettingsLoading() {
  return (
    <div className="flex h-full min-h-0 flex-col" aria-busy="true">
      <div className="flex min-h-0 flex-1 items-center justify-center gap-2 text-[13px] text-ink-muted">
        <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />
        正在加载设置…
      </div>
    </div>
  );
}

export interface SettingsPageProps {
  section: SettingsSectionId;
}

/**
 * 设置页（单分区 + 自动保存）：只渲染传入分区的 `.panel`，上方为会话进行中提示。
 * 不设保存按钮 / 脏状态 / 草稿：所有控件通过补丁立即或防抖落盘。
 */
export function SettingsPage({ section }: SettingsPageProps) {
  const { data: settings, isError, isFetching, error, refetch } = useSettingsData();
  const { state: pipelineState } = usePipeline();
  const running = pipelineState.running;
  const resetSection = useResetSettingsSection();
  const [resetTarget, setResetTarget] = useState<SettingsResetSection | null>(null);
  const [resetting, setResetting] = useState(false);

  const handleConfirmResetSection = async () => {
    if (!resetTarget || resetting) return;
    const target = resetTarget;
    setResetting(true);
    try {
      const saved = await resetSection(target);
      if (saved) {
        toast.success(`已恢复「${SETTINGS_SECTION_LABELS[target]}」默认设置`);
        setResetTarget(null);
      }
    } finally {
      setResetting(false);
    }
  };

  if (!settings) {
    if (isError) {
      return (
        <div className="flex h-full min-h-0 flex-col">
          <div className="flex min-h-0 flex-1 items-start px-6 pb-5 pt-4">
            <div role="alert" className="panel w-full max-w-lg p-5">
              <div className="flex items-start gap-3">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-destructive/12 text-destructive-text">
                  <TriangleAlert className="h-4 w-4" aria-hidden="true" />
                </span>
                <div className="min-w-0 space-y-1">
                  <p className="text-[13px] font-semibold text-ink">无法加载设置</p>
                  <p className="break-words text-xs leading-relaxed text-ink-muted">
                    {toErrorMessage(error)}
                  </p>
                </div>
              </div>
              <Button
                className="mt-4"
                variant="outline"
                size="sm"
                onClick={() => void refetch()}
                disabled={isFetching}
                aria-busy={isFetching}
              >
                <RefreshCw className={isFetching ? "animate-spin" : undefined} aria-hidden="true" />
                重试
              </Button>
            </div>
          </div>
        </div>
      );
    }
    return <SettingsLoading />;
  }

  const renderSection = () => {
    switch (section) {
      case "audio":
        return <AudioSection value={settings.audio} />;
      case "asr":
        return <AsrSection settings={settings} />;
      case "translation":
        return <TranslationSection settings={settings} />;
      case "overlay":
        return <OverlaySection value={settings.overlay} />;
      case "appearance":
        return <AppearanceSection value={settings.general} />;
      case "shortcuts":
        return <ShortcutsSection value={settings.general.shortcuts} />;
      case "about":
        return <AboutDataSection running={running} />;
    }
  };

  const resetDescription =
    resetTarget === "asr" || resetTarget === "translation"
      ? `确定恢复「${SETTINGS_SECTION_LABELS[resetTarget]}」的默认设置吗？该分区的自定义配置与已保存的 API 密钥都会重置，且无法撤销。`
      : resetTarget
        ? `确定恢复「${SETTINGS_SECTION_LABELS[resetTarget]}」的默认设置吗？该分区的自定义配置都会重置，且无法撤销。`
        : "";

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-5 pt-4">
        <div className="flex w-full max-w-[960px] min-w-0 flex-col gap-4">
          {running ? (
            <div
              role="status"
              className="flex items-start gap-2.5 rounded-xl border border-warning/25 bg-warning/[0.08] px-3.5 py-2.5 text-xs leading-relaxed text-warning-text"
            >
              <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <p>{RUNNING_NOTICE}</p>
            </div>
          ) : null}

          <SettingsSection
            id={section}
            title={SETTINGS_SECTION_LABELS[section]}
            description={SECTION_DESCRIPTIONS[section]}
            action={
              section !== "about" ? (
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2 text-xs text-ink-muted"
                  onClick={() => setResetTarget(section)}
                >
                  <RotateCcw aria-hidden="true" />
                  恢复本节默认
                </Button>
              ) : undefined
            }
          >
            {renderSection()}
          </SettingsSection>
        </div>
      </div>

      <Dialog
        open={resetTarget !== null}
        onOpenChange={(open) => {
          if (!open && !resetting) setResetTarget(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>恢复本节默认</DialogTitle>
            <DialogDescription>{resetDescription}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setResetTarget(null)}
              disabled={resetting}
            >
              取消
            </Button>
            <Button
              variant="destructive"
              size="sm"
              onClick={() => void handleConfirmResetSection()}
              disabled={resetting}
              aria-busy={resetting}
            >
              {resetting ? (
                <LoaderCircle className="animate-spin" aria-hidden="true" />
              ) : (
                <RotateCcw aria-hidden="true" />
              )}
              确认恢复
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
