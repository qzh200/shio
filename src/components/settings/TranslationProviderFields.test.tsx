import { fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSettings } from "@/test/fixtures";
import { handleInvoke } from "@/test/tauri";
import { renderWithProviders } from "@/test/render";
import type { TranslationProviderKind, TranslationSettings } from "@/types";
import { TranslationProviderFields } from "./TranslationProviderFields";

const invokeMock = vi.hoisted(() => vi.fn());
const bus = await vi.hoisted(async () => (await import("@/test/tauri")).createEventMocks());
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock, convertFileSrc: (path: string) => `asset://${path}` }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@/lib/api/events", () => bus.api);
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), message: vi.fn() } }));

const SECRET_STATUS = {
  asrOpenai: false, translationDeepl: false, translationMicrosoft: false, translationLlm: false, translationLibretranslate: false,
  translationBaidu: false, translationYoudao: false, translationTencent: false, translationAzure: false, translationVolcengine: false,
  translationCustom: false, keyringAvailable: true,
};
const BASE_TRANSLATION = makeSettings().translation;

function setupInvoke() {
  invokeMock.mockImplementation(handleInvoke({ secret_status: SECRET_STATUS, patch_settings: () => makeSettings() }));
}

function renderFields(
  provider: TranslationProviderKind,
  patch: Partial<TranslationSettings> = {},
  props: Partial<{ labelPrefix: string; disabled: boolean; hideLibreBaseUrl: boolean; idPrefix: string }> = {},
) {
  const onCommit = vi.fn();
  const value: TranslationSettings = { ...BASE_TRANSLATION, ...patch, provider };
  const result = renderWithProviders(
    <TranslationProviderFields idPrefix="tp" value={value} onCommit={onCommit} {...props} />,
  );
  return { onCommit, value, ...result };
}

function typeAndEnter(input: HTMLElement, value: string) {
  fireEvent.change(input, { target: { value } });
  fireEvent.keyDown(input, { key: "Enter" });
}

function typeAndBlur(input: HTMLElement, value: string) {
  fireEvent.change(input, { target: { value } });
  fireEvent.blur(input);
}

async function chooseOption(user: UserEvent, triggerName: string, optionName: string) {
  await user.click(screen.getByRole("combobox", { name: triggerName }));
  await user.click(await screen.findByRole("option", { name: optionName }));
}

beforeEach(() => {
  invokeMock.mockReset();
  bus.reset();
  setupInvoke();
});

describe("TranslationProviderFields", () => {
  it("renders the google info text without fields", () => {
    const { onCommit } = renderFields("google");
    expect(screen.getByText("Google 翻译无需额外配置。")).toBeInTheDocument();
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("commits DeepL API key and the Pro toggle", async () => {
    const user = userEvent.setup();
    const { onCommit } = renderFields("deepl");
    typeAndEnter(screen.getByLabelText("DeepL API Key"), "key-123");
    await waitFor(() => expect(onCommit).toHaveBeenCalledWith({ deepl: { apiKey: "key-123" } }));
    await user.click(screen.getByRole("switch", { name: "使用 DeepL Pro" }));
    expect(onCommit).toHaveBeenLastCalledWith({ deepl: { pro: true } });
  });

  it("commits microsoft fields with a label prefix", async () => {
    const { onCommit } = renderFields("microsoft", {}, { labelPrefix: "翻译" });
    typeAndEnter(screen.getByLabelText("翻译 API Key"), "ms-key");
    await waitFor(() => expect(onCommit).toHaveBeenCalledWith({ microsoft: { apiKey: "ms-key" } }));
    typeAndEnter(screen.getByLabelText("翻译区域"), "eastasia2");
    await waitFor(() => expect(onCommit).toHaveBeenLastCalledWith({ microsoft: { region: "eastasia2" } }));
  });

  it("commits baidu fields", async () => {
    const { onCommit } = renderFields("baidu");
    typeAndEnter(screen.getByLabelText("App ID"), "app-1");
    await waitFor(() => expect(onCommit).toHaveBeenCalledWith({ baidu: { appId: "app-1" } }));
    typeAndEnter(screen.getByLabelText("密钥"), "secret-1");
    await waitFor(() => expect(onCommit).toHaveBeenLastCalledWith({ baidu: { secretKey: "secret-1" } }));
  });

  it("commits youdao fields", async () => {
    const { onCommit } = renderFields("youdao");
    typeAndEnter(screen.getByLabelText("应用 ID"), "yd-app");
    await waitFor(() => expect(onCommit).toHaveBeenCalledWith({ youdao: { appKey: "yd-app" } }));
    typeAndEnter(screen.getByLabelText("应用密钥"), "yd-secret");
    await waitFor(() => expect(onCommit).toHaveBeenLastCalledWith({ youdao: { appSecret: "yd-secret" } }));
  });

  it("commits tencent fields", async () => {
    const { onCommit } = renderFields("tencent");
    typeAndEnter(screen.getByLabelText("SecretId"), "sid");
    await waitFor(() => expect(onCommit).toHaveBeenCalledWith({ tencent: { secretId: "sid" } }));
    typeAndEnter(screen.getByLabelText("SecretKey"), "skey");
    await waitFor(() => expect(onCommit).toHaveBeenLastCalledWith({ tencent: { secretKey: "skey" } }));
    typeAndEnter(screen.getByLabelText("地域"), "ap-shanghai");
    await waitFor(() => expect(onCommit).toHaveBeenLastCalledWith({ tencent: { region: "ap-shanghai" } }));
    typeAndEnter(screen.getByLabelText("项目 ID"), "42");
    await waitFor(() => expect(onCommit).toHaveBeenLastCalledWith({ tencent: { projectId: "42" } }));
  });

  it("commits azure fields", async () => {
    const { onCommit } = renderFields("azure");
    typeAndEnter(screen.getByLabelText("API Key"), "az-key");
    await waitFor(() => expect(onCommit).toHaveBeenCalledWith({ azure: { apiKey: "az-key" } }));
    typeAndEnter(screen.getByLabelText("区域"), "westus");
    await waitFor(() => expect(onCommit).toHaveBeenLastCalledWith({ azure: { region: "westus" } }));
  });

  it("commits volcengine fields", async () => {
    const { onCommit } = renderFields("volcengine");
    typeAndEnter(screen.getByLabelText("Access Key"), "ak");
    await waitFor(() => expect(onCommit).toHaveBeenCalledWith({ volcengine: { accessKey: "ak" } }));
    typeAndEnter(screen.getByLabelText("Secret Key"), "sk");
    await waitFor(() => expect(onCommit).toHaveBeenLastCalledWith({ volcengine: { secretKey: "sk" } }));
    typeAndEnter(screen.getByLabelText("App ID（可选）"), "app-9");
    await waitFor(() => expect(onCommit).toHaveBeenLastCalledWith({ volcengine: { appId: "app-9" } }));
  });

  it("renders the custom endpoint, info text, and header editor", async () => {
    const user = userEvent.setup();
    const { onCommit } = renderFields("custom", { custom: { url: "", apiKey: "", headers: [] } });
    expect(screen.getByText(/请求为 POST JSON/)).toBeInTheDocument();
    expect(screen.getByText("未设置自定义请求头；配置 API Key 时会自动附加 Authorization: Bearer。")).toBeInTheDocument();
    typeAndEnter(screen.getByLabelText("服务地址"), "https://example.com/translate");
    await waitFor(() => expect(onCommit).toHaveBeenCalledWith({ custom: { url: "https://example.com/translate" } }));
    typeAndEnter(screen.getByLabelText("API Key"), "custom-key");
    await waitFor(() => expect(onCommit).toHaveBeenLastCalledWith({ custom: { apiKey: "custom-key" } }));
    await user.click(screen.getByRole("button", { name: "添加请求头" }));
    expect(onCommit).toHaveBeenLastCalledWith({ custom: { headers: [{ name: "", value: "" }] } });
  });

  it("edits and deletes custom headers with multiple rows", () => {
    const { onCommit } = renderFields("custom", {
      custom: { url: "https://example.com", apiKey: "", headers: [{ name: "X-One", value: "1" }, { name: "X-Two", value: "2" }] },
    });
    expect(screen.queryByText("未设置自定义请求头；配置 API Key 时会自动附加 Authorization: Bearer。")).not.toBeInTheDocument();
    const nameInputs = screen.getAllByLabelText("请求头名称");
    const valueInputs = screen.getAllByLabelText("请求头值");
    expect(nameInputs).toHaveLength(2);
    expect(valueInputs).toHaveLength(2);
    typeAndEnter(nameInputs[0], "X-Renamed");
    expect(onCommit).toHaveBeenLastCalledWith({
      custom: { headers: [{ name: "X-Renamed", value: "1" }, { name: "X-Two", value: "2" }] },
    });
    typeAndEnter(valueInputs[1], "22");
    expect(onCommit).toHaveBeenLastCalledWith({
      custom: { headers: [{ name: "X-One", value: "1" }, { name: "X-Two", value: "22" }] },
    });
    fireEvent.click(screen.getByRole("button", { name: "删除请求头 1" }));
    expect(onCommit).toHaveBeenLastCalledWith({ custom: { headers: [{ name: "X-Two", value: "2" }] } });
  });

  it("commits libretranslate base url and api key and honors hideLibreBaseUrl", async () => {
    const first = renderFields("libretranslate");
    typeAndEnter(screen.getByLabelText("服务地址"), "http://localhost:5000");
    await waitFor(() => expect(first.onCommit).toHaveBeenCalledWith({ libretranslate: { baseUrl: "http://localhost:5000" } }));
    typeAndEnter(screen.getByLabelText("API Key"), "lt-key");
    await waitFor(() => expect(first.onCommit).toHaveBeenLastCalledWith({ libretranslate: { apiKey: "lt-key" } }));
    first.unmount();

    renderFields("libretranslate", {}, { hideLibreBaseUrl: true, labelPrefix: "备用" });
    expect(screen.queryByLabelText("备用 服务地址")).not.toBeInTheDocument();
    expect(screen.getByLabelText("备用 API Key")).toBeInTheDocument();
  });

  it("commits all LLM fields including presets, sliders, numbers and prompt template", async () => {
    const user = userEvent.setup();
    const { onCommit } = renderFields(
      "llm",
      {
        llm: {
          ...BASE_TRANSLATION.llm,
          baseUrl: "http://custom.local/v1",
          model: "custom-model",
          domainPreset: "general",
        },
      },
      { labelPrefix: "翻译" },
    );
    typeAndEnter(screen.getByLabelText("翻译 服务地址"), "http://next.local/v1");
    await waitFor(() => expect(onCommit).toHaveBeenCalledWith({ llm: { baseUrl: "http://next.local/v1" } }));
    typeAndEnter(screen.getByLabelText("翻译 API Key"), "llm-key");
    await waitFor(() => expect(onCommit).toHaveBeenLastCalledWith({ llm: { apiKey: "llm-key" } }));
    typeAndEnter(screen.getByLabelText("翻译模型"), "next-model");
    await waitFor(() => expect(onCommit).toHaveBeenLastCalledWith({ llm: { model: "next-model" } }));

    await chooseOption(user, "服务预设", "OpenAI");
    expect(onCommit).toHaveBeenLastCalledWith({ llm: { baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini" } });

    fireEvent.click(screen.getByText("高级选项"));
    await chooseOption(user, "领域预设", "游戏");
    expect(onCommit).toHaveBeenLastCalledWith({ llm: { domainPreset: "game" } });

    typeAndBlur(screen.getByRole("spinbutton", { name: "温度" }), "0.5");
    await waitFor(() => expect(onCommit).toHaveBeenLastCalledWith({ llm: { temperature: 0.5 } }));
    typeAndBlur(screen.getByRole("spinbutton", { name: "最大输出 Token" }), "1024");
    await waitFor(() => expect(onCommit).toHaveBeenLastCalledWith({ llm: { maxTokens: 1024 } }));
    typeAndBlur(screen.getByRole("spinbutton", { name: "上下文条数" }), "8");
    await waitFor(() => expect(onCommit).toHaveBeenLastCalledWith({ llm: { contextSize: 8 } }));
    typeAndBlur(screen.getByRole("spinbutton", { name: "输入价格（每百万 Token）" }), "1.5");
    await waitFor(() => expect(onCommit).toHaveBeenLastCalledWith({ llm: { priceInputPerMillion: 1.5 } }));
    typeAndBlur(screen.getByRole("spinbutton", { name: "输出价格（每百万 Token）" }), "2.5");
    await waitFor(() => expect(onCommit).toHaveBeenLastCalledWith({ llm: { priceOutputPerMillion: 2.5 } }));
    typeAndBlur(screen.getByLabelText("自定义提示词模板"), "translate {text} to {target}");
    await waitFor(() => expect(onCommit).toHaveBeenLastCalledWith({ llm: { promptTemplate: "translate {text} to {target}" } }));
  });

  it("shows the matched LLM preset and falls back to the general domain hint for unknown values", () => {
    const first = renderFields("llm");
    expect(screen.getByRole("combobox", { name: "服务预设" })).toHaveTextContent("Ollama（本地）");
    expect(screen.getByText("默认翻译风格，适用于日常对话与字幕。")).toBeInTheDocument();
    first.unmount();

    renderFields("llm", {
      llm: { ...BASE_TRANSLATION.llm, domainPreset: "unknown" as typeof BASE_TRANSLATION.llm.domainPreset },
    });
    expect(screen.getByText("默认翻译风格，适用于日常对话与字幕。")).toBeInTheDocument();
  });

  it("disables controls when disabled is set", () => {
    const first = renderFields("deepl", {}, { disabled: true });
    expect(screen.getByLabelText("DeepL API Key")).toBeDisabled();
    expect(screen.getByRole("switch", { name: "使用 DeepL Pro" })).toBeDisabled();
    first.unmount();

    const second = renderFields("custom", {
      custom: { url: "", apiKey: "", headers: [{ name: "A", value: "1" }] },
    }, { disabled: true });
    expect(screen.getByRole("button", { name: "添加请求头" })).toBeDisabled();
    expect(screen.getByLabelText("请求头名称")).toBeDisabled();
    expect(screen.getByLabelText("请求头值")).toBeDisabled();
    expect(screen.getByRole("button", { name: "删除请求头 1" })).toBeDisabled();
    second.unmount();

    renderFields("llm", {}, { disabled: true });
    expect(screen.getByRole("combobox", { name: "服务预设" })).toBeDisabled();
    expect(screen.getByLabelText("服务地址")).toBeDisabled();
    expect(screen.getByRole("spinbutton", { name: "温度" })).toBeDisabled();
    expect(screen.getByLabelText("自定义提示词模板")).toBeDisabled();
  });
});
