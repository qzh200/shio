import { Ban, Globe, SlidersHorizontal, type LucideIcon } from "lucide-react";
import type { ProxyMode, ProxySettings } from "@/types";
import { useI18n } from "@/lib/i18n";
import { Field, SettingTextInput } from "@/components/settings/fields";
import { SegmentedField } from "@/components/settings/SegmentedField";
import { usePatchSettings } from "../useSettings";
const PROXY_MODE_OPTIONS: ReadonlyArray<{ value: ProxyMode; label: string; icon: LucideIcon }> = [
  { value: "auto", label: "自动识别", icon: Globe },
  { value: "custom", label: "自定义代理", icon: SlidersHorizontal },
  { value: "off", label: "关闭代理", icon: Ban },
];
const MODE_HINTS: Record<ProxyMode, string> = {
  auto: "自动使用系统代理设置。",
  custom: "通过指定代理访问网络。",
  off: "不使用代理，直接连接。",
};
export interface NetworkSectionProps { value: ProxySettings }
/** 网络代理模式与自定义代理地址：所有修改自动保存。 */
export function NetworkSection({ value }: NetworkSectionProps) {
  const { t } = useI18n();
  const patch = usePatchSettings();
  const commit = (next: Partial<ProxySettings>) => void patch({ proxy: next });
  return (
    <div className="flex flex-col gap-5">
      <SegmentedField label={t("代理模式")} labelId="settings-proxy-mode-label" value={value.mode} options={PROXY_MODE_OPTIONS.map((option) => ({ ...option, label: t(option.label) }))} hint={t(MODE_HINTS[value.mode])} onChange={(mode) => commit({ mode })} />
      {value.mode === "custom" ? (
        <div className="border-t border-line pt-5">
          <Field id="settings-proxy-url" label={t("代理地址")}>
            <SettingTextInput id="settings-proxy-url" value={value.url} placeholder="http://127.0.0.1:7890" mono onCommit={(url) => patch({ proxy: { url } })} />
            <p className="text-[11.5px] leading-relaxed text-ink-faint">{t("支持 HTTP、HTTPS 与 SOCKS5，例如 http://127.0.0.1:7890；需要认证时写成 http://用户名:密码@主机:端口。")}</p>
          </Field>
        </div>
      ) : null}
      <p className="border-t border-line pt-5 text-[11.5px] leading-relaxed text-ink-faint">{t("适用于翻译、语音识别、模型下载与更新；会话进行中修改将在下次开始会话时生效。")}</p>
    </div>
  );
}
