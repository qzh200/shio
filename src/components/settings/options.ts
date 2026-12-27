import type { ModelDownloadSource, UiLanguage } from "@/types";
const options = <T extends string>(pairs: ReadonlyArray<readonly [T, string]>): ReadonlyArray<{ value: T; label: string }> => pairs.map(([value, label]) => ({ value, label }));
export const UI_LANGUAGE_OPTIONS = options<UiLanguage>([["zh", "简体中文"], ["en", "English"]]);
export const MODEL_DOWNLOAD_SOURCE_OPTIONS = options<ModelDownloadSource>([["official", "官方 HuggingFace"], ["mirror", "国内镜像 hf-mirror"]]);
