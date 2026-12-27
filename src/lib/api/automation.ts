import type { AppRule } from "@/types";

/** 进程名规范化：取文件名、转小写并去掉 `.exe` 后缀（与后端 `automation::match_rule` 一致）。 */
export function normalizeProcessName(name: string): string {
  const base = name.trim().split(/[\\/]/).pop()?.trim() ?? "";
  return base.toLowerCase().replace(/\.exe$/, "");
}

/** 规范化一条应用规则；进程名或预设为空时返回 `null`。 */
export function normalizeAppRule(rule: AppRule): AppRule | null {
  const processName = rule.processName.trim().split(/[\\/]/).pop()?.trim() ?? "";
  const presetId = rule.presetId.trim();
  if (processName === "" || presetId === "") return null;
  return { processName, presetId };
}

/** 新增或替换同进程名的规则。 */
export function upsertAppRule(rules: AppRule[], rule: AppRule): AppRule[] {
  const normalized = normalizeAppRule(rule);
  if (!normalized) return rules;
  const key = normalizeProcessName(normalized.processName);
  const index = rules.findIndex((item) => normalizeProcessName(item.processName) === key);
  if (index === -1) return [...rules, normalized];
  return rules.map((item, i) => (i === index ? normalized : item));
}

/** 删除指定进程名的规则。 */
export function removeAppRule(rules: AppRule[], processName: string): AppRule[] {
  const key = normalizeProcessName(processName);
  return rules.filter((item) => normalizeProcessName(item.processName) !== key);
}
