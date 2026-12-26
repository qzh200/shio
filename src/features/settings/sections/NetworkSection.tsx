import { Ban, Globe, SlidersHorizontal, type LucideIcon } from "lucide-react";
import type { ProxyMode, ProxySettings } from "@/types";
import { Field, SettingTextInput } from "@/components/settings/fields";
import { SegmentedField } from "@/components/settings/SegmentedField";
import { usePatchSettings } from "../useSettings";
const PROXY_MODE_OPTIONS: ReadonlyArray<{ value: ProxyMode; label: string; icon: LucideIcon }> = [
  { value: "auto", label: "自动识别", icon: Globe },
  { value: "custom", label: "自定义代理", icon: SlidersHorizontal },
  { value: "off", label: "关闭代理", icon: Ban },
];
const MODE_HINTS: Record<ProxyMode, string> = {
  auto: "自动读取系统代理设置与环境变量（HTTP_PROXY / HTTPS_PROXY / ALL_PROXY）。",
  custom: "所有网络请求都通过指定代理发送，支持 HTTP、HTTPS 与 SOCKS 代理。",
  off: "忽略系统代理与环境变量，所有网络请求直连。",
};
export interface NetworkSectionProps { value: ProxySettings }
/** 网络代理模式与自定义代理地址：所有修改自动保存。 */
export function NetworkSection({ value }: NetworkSectionProps) {
  const patch = usePatchSettings();
  const commit = (next: Partial<ProxySettings>) => void patch({ proxy: next });
  return (
    <div className="flex flex-col gap-5">
      <SegmentedField label="代理模式" labelId="settings-proxy-mode-label" value={value.mode} options={PROXY_MODE_OPTIONS} hint={MODE_HINTS[value.mode]} onChange={(mode) => commit({ mode })} />
      {value.mode === "custom" ? (
        <div className="border-t border-line pt-5">
          <Field id="settings-proxy-url" label="代理地址">
            <SettingTextInput id="settings-proxy-url" value={value.url} placeholder="http://127.0.0.1:7890" mono onCommit={(url) => patch({ proxy: { url } })} />
            <p className="text-[11.5px] leading-relaxed text-ink-faint">支持 http://、https://、socks5:// 与 socks5h://；例如 http://127.0.0.1:7890 或 socks5://127.0.0.1:1080，需要认证时写成 http://user:pass@host:port。</p>
          </Field>
        </div>
      ) : null}
      <p className="border-t border-line pt-5 text-[11.5px] leading-relaxed text-ink-faint">代理用于翻译服务、OpenAI 兼容识别、模型下载与检查更新；正在进行的会话将在下次开始会话时使用新的代理。</p>
    </div>
  );
}
