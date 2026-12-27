import { fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSettings } from "@/test/fixtures";
import { handleInvoke } from "@/test/tauri";
import { renderWithProviders } from "@/test/render";
import type { TranslationProviderKind, TranslationSettings } from "@/types";
import { LlmAdvancedFields, TranslationProviderFields } from "./TranslationProviderFields";

const invokeMock = vi.hoisted(() => vi.fn());
const bus = await vi.hoisted(async () => (await import("@/test/tauri")).createEventMocks());
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock, convertFileSrc: (path: string) => `asset://${path}` }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@/lib/api/events", () => bus.api);
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), message: vi.fn() } }));

const SECRET_STATUS = { asrOpenai: false, translationDeepl: false, translationLlm: false, translationCustom: false, keyringAvailable: true };
const BASE_TRANSLATION = makeSettings().translation;

function setupInvoke() {
  invokeMock.mockImplementation(handleInvoke({ secret_status: SECRET_STATUS, patch_settings: () => makeSettings() }));
}

function renderFields(
  provider: TranslationProviderKind,
  patch: Partial<TranslationSettings> = {},
  props: Partial<{ labelPrefix: string; disabled: boolean; idPrefix: string }> = {},
) {
  const onCommit = vi.fn();
  const value: TranslationSettings = { ...BASE_TRANSLATION, ...patch, provider };
  const result = renderWithProviders(
    <TranslationProviderFields idPrefix="tp" value={value} onCommit={onCommit} {...props} />,
  );
  return { onCommit, value, ...result };
}

function renderLlmAdvanced(patch: Partial<TranslationSettings> = {}, props: Partial<{ disabled: boolean; idPrefix: string }> = {}) {
  const onCommit = vi.fn();
  const value: TranslationSettings = { ...BASE_TRANSLATION, ...patch, provider: "llm" };
  const result = renderWithProviders(
    <LlmAdvancedFields idPrefix="tp" value={value} onCommit={onCommit} {...props} />,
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

  it("commits LLM preset, base URL, API key and model without advanced params", async () => {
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
    expect(screen.queryByRole("spinbutton", { name: "温度" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("自定义提示词模板")).not.toBeInTheDocument();
    expect(screen.queryByText("高级选项")).not.toBeInTheDocument();
  });

  it("shows the matched LLM preset", () => {
    renderFields("llm");
    expect(screen.getByRole("combobox", { name: "服务预设" })).toHaveTextContent("Ollama（本地）");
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
    expect(screen.getByLabelText("模型")).toBeDisabled();
  });
});

describe("LlmAdvancedFields", () => {
  it("commits domain preset, sliders, numbers and prompt template", async () => {
    const user = userEvent.setup();
    const { onCommit } = renderLlmAdvanced({
      llm: { ...BASE_TRANSLATION.llm, domainPreset: "general" },
    });
    await chooseOption(user, "领域预设", "游戏");
    expect(onCommit).toHaveBeenLastCalledWith({ llm: { domainPreset: "game" } });

    typeAndBlur(screen.getByRole("spinbutton", { name: "温度" }), "0.5");
    await waitFor(() => expect(onCommit).toHaveBeenLastCalledWith({ llm: { temperature: 0.5 } }));
    typeAndBlur(screen.getByRole("spinbutton", { name: "最大输出 Token" }), "1024");
    await waitFor(() => expect(onCommit).toHaveBeenLastCalledWith({ llm: { maxTokens: 1024 } }));
    typeAndBlur(screen.getByRole("spinbutton", { name: "上下文条数" }), "8");
    await waitFor(() => expect(onCommit).toHaveBeenLastCalledWith({ llm: { contextSize: 8 } }));
    typeAndBlur(screen.getByLabelText("自定义提示词模板"), "translate {text} to {target}");
    await waitFor(() => expect(onCommit).toHaveBeenLastCalledWith({ llm: { promptTemplate: "translate {text} to {target}" } }));
  });

  it("falls back to the general domain hint for unknown values", () => {
    const first = renderLlmAdvanced();
    expect(screen.getByText("默认翻译风格，适用于日常对话与字幕。")).toBeInTheDocument();
    first.unmount();

    renderLlmAdvanced({
      llm: { ...BASE_TRANSLATION.llm, domainPreset: "unknown" as typeof BASE_TRANSLATION.llm.domainPreset },
    });
    expect(screen.getByText("默认翻译风格，适用于日常对话与字幕。")).toBeInTheDocument();
  });

  it("disables all advanced controls when disabled is set", () => {
    renderLlmAdvanced({}, { disabled: true });
    expect(screen.getByRole("combobox", { name: "领域预设" })).toBeDisabled();
    expect(screen.getByRole("spinbutton", { name: "温度" })).toBeDisabled();
    expect(screen.getByRole("spinbutton", { name: "最大输出 Token" })).toBeDisabled();
    expect(screen.getByRole("spinbutton", { name: "上下文条数" })).toBeDisabled();
    expect(screen.getByLabelText("自定义提示词模板")).toBeDisabled();
  });
});
