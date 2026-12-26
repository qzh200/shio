import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { SETTINGS_SECTION_ICONS } from "@/lib/icons";
import type { SettingsSectionId } from "@/lib/navigation";
import { SectionHeading } from "./SectionHeading";

export interface SettingsSectionProps {
  id: SettingsSectionId;
  title: string;
  description: string;
  /** 覆盖默认分区图标（一般不需要传）。 */
  icon?: LucideIcon;
  action?: ReactNode;
  children: ReactNode;
}

/** 设置分区容器：单个 `.panel`，头部为 SectionHeading，正文 px-5 py-5。 */
export function SettingsSection({
  id,
  title,
  description,
  icon,
  action,
  children,
}: SettingsSectionProps) {
  const titleId = `settings-${id}-title`;
  return (
    <section
      id={`settings-${id}`}
      aria-labelledby={titleId}
      className="panel overflow-hidden"
    >
      <div className="border-b border-line px-5 py-4">
        <SectionHeading
          titleId={titleId}
          icon={icon ?? SETTINGS_SECTION_ICONS[id]}
          title={title}
          description={description}
          action={action}
        />
      </div>
      <div className="px-5 py-5">{children}</div>
    </section>
  );
}
