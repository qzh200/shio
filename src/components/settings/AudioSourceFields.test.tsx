import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSettings } from "@/test/fixtures";
import { handleInvoke } from "@/test/tauri";
import { renderWithProviders } from "@/test/render";
import { AudioDeviceSelect, AudioProcessMultiSelect, AudioProcessSelect } from "./AudioSourceFields";

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock, convertFileSrc: (path: string) => `asset://${path}` }));

const SETTINGS = makeSettings();
const DEVICES = [
  { id: "spk", name: "扬声器", isDefault: true },
  { id: "headset", name: "耳机", isDefault: false },
];
const PROCESSES = [
  { pid: 1, name: "Spotify", active: true },
  { pid: 2, name: "Chrome", active: false },
];

function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function setupInvoke(overrides: Record<string, unknown> = {}) {
  invokeMock.mockImplementation(handleInvoke({ get_settings: SETTINGS, list_audio_devices: DEVICES, list_audio_processes: PROCESSES, ...overrides }));
}

beforeEach(() => {
  invokeMock.mockReset();
  setupInvoke();
});

describe("AudioDeviceSelect", () => {
  it("shows a loading line and disables the select until devices resolve", async () => {
    const pending = deferred<typeof DEVICES>();
    setupInvoke({ list_audio_devices: () => pending.promise });
    renderWithProviders(<AudioDeviceSelect id="dev" label="输入设备" kind="loopback" value={null} onChange={vi.fn()} />);
    expect(screen.getByText("正在读取音频设备…")).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "输入设备" })).toBeDisabled();
    await act(async () => {
      pending.resolve([]);
    });
    expect(await screen.findByText("未检测到可用设备，将使用系统默认设备。")).toBeInTheDocument();
    expect(screen.queryByText("正在读取音频设备…")).not.toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "输入设备" })).toBeEnabled();
    expect(invokeMock).toHaveBeenCalledWith("list_audio_devices", { kind: "loopback" });
  });

  it("renders a retryable error and keeps the select disabled", async () => {
    let attempts = 0;
    setupInvoke({
      list_audio_devices: () => {
        attempts += 1;
        if (attempts === 1) throw { message: "设备枚举失败" };
        return DEVICES;
      },
    });
    const user = userEvent.setup();
    renderWithProviders(<AudioDeviceSelect id="dev" label="麦克风设备" kind="microphone" value={null} onChange={vi.fn()} />);
    expect(await screen.findByText(/读取音频设备失败：设备枚举失败/)).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "麦克风设备" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(attempts).toBe(2));
    await waitFor(() => expect(screen.queryByText(/读取音频设备失败/)).not.toBeInTheDocument());
    expect(screen.getByRole("combobox", { name: "麦克风设备" })).toBeEnabled();
    expect(invokeMock).toHaveBeenCalledWith("list_audio_devices", { kind: "microphone" });
  });

  it("lists devices with the default marker and emits only real changes", async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    const first = renderWithProviders(<AudioDeviceSelect id="dev" label="输入设备" kind="loopback" value={null} onChange={onChange} />);
    const select = screen.getByRole("combobox", { name: "输入设备" });
    await waitFor(() => expect(select).toBeEnabled());
    await user.click(select);
    expect(await screen.findByRole("option", { name: "系统默认设备" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "扬声器（默认）" })).toBeInTheDocument();
    await user.click(screen.getByRole("option", { name: "耳机" }));
    expect(onChange).toHaveBeenCalledWith("headset");
    onChange.mockClear();
    first.unmount();

    renderWithProviders(<AudioDeviceSelect id="dev" label="输入设备" kind="loopback" value="spk" onChange={onChange} />);
    await waitFor(() => expect(screen.getByRole("combobox", { name: "输入设备" })).toHaveTextContent("扬声器（默认）"));
    await user.click(screen.getByRole("combobox", { name: "输入设备" }));
    await user.click(await screen.findByRole("option", { name: "扬声器（默认）" }));
    expect(onChange).not.toHaveBeenCalled();
    await user.click(screen.getByRole("combobox", { name: "输入设备" }));
    await user.click(await screen.findByRole("option", { name: "系统默认设备" }));
    expect(onChange).toHaveBeenCalledWith(null);
  });

  it("keeps a configured missing device visible as a disabled option", async () => {
    const user = userEvent.setup();
    renderWithProviders(<AudioDeviceSelect id="dev" label="输入设备" kind="loopback" value="removed-device" onChange={vi.fn()} />);
    const select = screen.getByRole("combobox", { name: "输入设备" });
    await waitFor(() => expect(select).toBeEnabled());
    await user.click(select);
    const missing = await screen.findByRole("option", { name: "原设备不可用" });
    expect(missing).toHaveAttribute("aria-disabled", "true");
    expect(screen.queryByRole("option", { name: "removed-device" })).not.toBeInTheDocument();
  });

  it("does not mark a configured device as missing when it exists", async () => {
    const user = userEvent.setup();
    renderWithProviders(<AudioDeviceSelect id="dev" label="输入设备" kind="loopback" value="headset" onChange={vi.fn()} />);
    const select = screen.getByRole("combobox", { name: "输入设备" });
    await waitFor(() => expect(select).toBeEnabled());
    await user.click(select);
    expect(await screen.findByRole("option", { name: "耳机" })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "原设备不可用" })).not.toBeInTheDocument();
  });

  it("respects the disabled prop", async () => {
    renderWithProviders(<AudioDeviceSelect id="dev" label="输入设备" kind="loopback" value={null} disabled onChange={vi.fn()} />);
    expect(screen.getByRole("combobox", { name: "输入设备" })).toBeDisabled();
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("list_audio_devices", { kind: "loopback" }));
    expect(screen.getByRole("combobox", { name: "输入设备" })).toBeDisabled();
  });
});

describe("AudioProcessMultiSelect", () => {
  it("shows loading state and disables refresh while fetching", async () => {
    const pending = deferred<typeof PROCESSES>();
    setupInvoke({ list_audio_processes: () => pending.promise });
    renderWithProviders(<AudioProcessMultiSelect id="proc" label="目标应用" value={[]} exclude={[]} onChange={vi.fn()} onExcludeChange={vi.fn()} />);
    expect(screen.getByText("正在读取应用列表…")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "刷新应用列表" })).toBeDisabled();
    expect(screen.getByRole("combobox", { name: "添加排除应用" })).toBeDisabled();
    await act(async () => {
      pending.resolve(PROCESSES);
    });
    expect(await screen.findByRole("button", { name: "Spotify（正在播放）" })).toBeInTheDocument();
    expect(screen.queryByText("正在读取应用列表…")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "刷新应用列表" })).toBeEnabled();
  });

  it("shows a retryable error and recovers on retry", async () => {
    let attempts = 0;
    setupInvoke({
      list_audio_processes: () => {
        attempts += 1;
        if (attempts === 1) throw { message: "进程枚举失败" };
        return PROCESSES;
      },
    });
    const user = userEvent.setup();
    renderWithProviders(<AudioProcessMultiSelect id="proc" label="目标应用" value={[]} exclude={[]} onChange={vi.fn()} onExcludeChange={vi.fn()} />);
    expect(await screen.findByText(/读取应用列表失败：进程枚举失败/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByRole("button", { name: "Chrome" })).toBeInTheDocument();
    expect(screen.queryByText(/读取应用列表失败/)).not.toBeInTheDocument();
  });

  it("renders the empty state when no processes are playing", async () => {
    setupInvoke({ list_audio_processes: [] });
    renderWithProviders(<AudioProcessMultiSelect id="proc" label="目标应用" value={[]} exclude={[]} onChange={vi.fn()} onExcludeChange={vi.fn()} />);
    expect(await screen.findByText("未检测到正在播放声音的应用。")).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "添加排除应用" })).toBeDisabled();
  });

  it("deduplicates process names preferring active instances and sorts active first", async () => {
    setupInvoke({
      list_audio_processes: [
        { pid: 1, name: "Beta", active: false },
        { pid: 2, name: "Alpha", active: false },
        { pid: 3, name: "Alpha", active: true },
        { pid: 4, name: "Gamma", active: true },
      ],
    });
    const user = userEvent.setup();
    const onChange = vi.fn();
    renderWithProviders(<AudioProcessMultiSelect id="proc" label="目标应用" value={[]} exclude={[]} onChange={onChange} onExcludeChange={vi.fn()} />);
    const group = screen.getByRole("group", { name: "目标应用" });
    await waitFor(() => expect(within(group).getAllByRole("button")).toHaveLength(3));
    const buttons = within(group).getAllByRole("button");
    expect(buttons.map((button) => button.textContent)).toEqual(["Alpha（正在播放）", "Gamma（正在播放）", "Beta"]);
    await user.click(buttons[2]);
    expect(onChange).toHaveBeenCalledWith(["Beta"]);
  });

  it("shows selected chips and missing processes, removing them on click", async () => {
    setupInvoke({ list_audio_processes: [{ pid: 1, name: "Alpha", active: true }] });
    const user = userEvent.setup();
    const onChange = vi.fn();
    renderWithProviders(<AudioProcessMultiSelect id="proc" label="目标应用" value={["Ghost", "Alpha"]} exclude={[]} onChange={onChange} onExcludeChange={vi.fn()} />);
    const missing = await screen.findByRole("button", { name: "Ghost · 不可用" });
    expect(screen.getByLabelText("已选应用")).toHaveTextContent("Ghost");
    await user.click(missing);
    expect(onChange).toHaveBeenCalledWith(["Alpha"]);
    onChange.mockClear();
    await user.click(screen.getByRole("button", { name: "移除 Ghost" }));
    expect(onChange).toHaveBeenCalledWith(["Alpha"]);
    onChange.mockClear();
    await user.click(screen.getByRole("button", { name: "移除 Alpha" }));
    expect(onChange).toHaveBeenCalledWith(["Ghost"]);
  });

  it("shows an all-selected message when every process is chosen", async () => {
    setupInvoke({ list_audio_processes: [{ pid: 1, name: "Spotify", active: true }] });
    renderWithProviders(<AudioProcessMultiSelect id="proc" label="目标应用" value={["Spotify"]} exclude={[]} onChange={vi.fn()} onExcludeChange={vi.fn()} />);
    expect(await screen.findByText("已选择全部应用")).toBeInTheDocument();
  });

  it("adds and removes excluded applications", async () => {
    const user = userEvent.setup();
    const onExcludeChange = vi.fn();
    const first = renderWithProviders(<AudioProcessMultiSelect id="proc" label="目标应用" value={[]} exclude={["Chrome"]} onChange={vi.fn()} onExcludeChange={onExcludeChange} />);
    const removeChip = await screen.findByRole("button", { name: "取消排除 Chrome" });
    await user.click(removeChip);
    expect(onExcludeChange).toHaveBeenCalledWith([]);
    onExcludeChange.mockClear();
    const excludeSelect = screen.getByRole("combobox", { name: "添加排除应用" });
    await waitFor(() => expect(excludeSelect).toBeEnabled());
    await user.click(excludeSelect);
    expect(screen.queryByRole("option", { name: "Chrome" })).not.toBeInTheDocument();
    await user.click(await screen.findByRole("option", { name: "Spotify" }));
    expect(onExcludeChange).toHaveBeenCalledWith(["Chrome", "Spotify"]);
    first.unmount();

    renderWithProviders(<AudioProcessMultiSelect id="proc" label="目标应用" value={[]} exclude={[]} onChange={vi.fn()} onExcludeChange={onExcludeChange} />);
    await screen.findByRole("button", { name: "Spotify（正在播放）" });
    expect(screen.queryByRole("button", { name: /取消排除/ })).not.toBeInTheDocument();
  });

  it("renders compact mode with inline chips, refresh icon and no exclude list", async () => {
    let calls = 0;
    setupInvoke({
      list_audio_processes: () => {
        calls += 1;
        return [{ pid: 1, name: "Spotify", active: true }, { pid: 2, name: "Chrome", active: false }];
      },
    });
    const user = userEvent.setup();
    const onChange = vi.fn();
    renderWithProviders(<AudioProcessMultiSelect id="proc" label="目标应用" compact value={["Spotify"]} exclude={[]} onChange={onChange} onExcludeChange={vi.fn()} />);
    const group = screen.getByRole("group", { name: "目标应用" });
    expect(screen.queryByText("排除应用")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("已选应用")).not.toBeInTheDocument();
    await waitFor(() => expect(within(group).getByRole("button", { name: "Chrome" })).toBeInTheDocument());
    expect(within(group).getByText("Spotify")).toBeInTheDocument();
    await user.click(within(group).getByRole("button", { name: "移除 Spotify" }));
    expect(onChange).toHaveBeenCalledWith([]);
    await user.click(within(group).getByRole("button", { name: "Chrome" }));
    expect(onChange).toHaveBeenCalledWith(["Spotify", "Chrome"]);
    const refresh = screen.getByRole("button", { name: "刷新应用列表" });
    await user.click(refresh);
    await waitFor(() => expect(calls).toBe(2));
  });

  it("compact mode shows loading, error, empty and all-selected states", async () => {
    const pending = deferred<typeof PROCESSES>();
    setupInvoke({ list_audio_processes: () => pending.promise });
    const { unmount } = renderWithProviders(<AudioProcessMultiSelect id="proc" label="目标应用" compact value={[]} exclude={[]} onChange={vi.fn()} onExcludeChange={vi.fn()} />);
    expect(screen.getByText("正在读取应用列表…")).toBeInTheDocument();
    await act(async () => {
      pending.resolve([]);
    });
    expect(await screen.findByText("未检测到正在播放声音的应用。")).toBeInTheDocument();
    unmount();

    let attempts = 0;
    setupInvoke({
      list_audio_processes: () => {
        attempts += 1;
        if (attempts === 1) throw { message: "紧凑错误" };
        return [{ pid: 1, name: "Spotify", active: true }];
      },
    });
    const second = renderWithProviders(<AudioProcessMultiSelect id="proc" label="目标应用" compact value={[]} exclude={[]} onChange={vi.fn()} onExcludeChange={vi.fn()} />);
    expect(await screen.findByText(/读取应用列表失败：紧凑错误/)).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByRole("button", { name: "Spotify（正在播放）" })).toBeInTheDocument();
    second.unmount();

    setupInvoke({ list_audio_processes: [{ pid: 1, name: "Spotify", active: true }] });
    renderWithProviders(<AudioProcessMultiSelect id="proc" label="目标应用" compact value={["Spotify"]} exclude={[]} onChange={vi.fn()} onExcludeChange={vi.fn()} />);
    expect(await screen.findByText("已选择全部应用")).toBeInTheDocument();
  });

  it("disables all interactive controls when disabled", async () => {
    setupInvoke({ list_audio_processes: [{ pid: 1, name: "Spotify", active: true }] });
    renderWithProviders(<AudioProcessMultiSelect id="proc" label="目标应用" value={["Missing"]} exclude={["Chrome"]} disabled onChange={vi.fn()} onExcludeChange={vi.fn()} />);
    expect(await screen.findByRole("button", { name: "Missing · 不可用" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "移除 Missing" })).toBeDisabled();
    expect(await screen.findByRole("button", { name: "Spotify（正在播放）" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "取消排除 Chrome" })).toBeDisabled();
    expect(screen.getByRole("combobox", { name: "添加排除应用" })).toBeDisabled();
  });
});

describe("AudioProcessSelect", () => {
  it("shows loading state with disabled select and refresh", async () => {
    const pending = deferred<typeof PROCESSES>();
    setupInvoke({ list_audio_processes: () => pending.promise });
    renderWithProviders(<AudioProcessSelect id="proc" label="应用" value={null} onChange={vi.fn()} />);
    expect(screen.getByText("正在读取应用列表…")).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "应用" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "刷新应用列表" })).toBeDisabled();
    await act(async () => {
      pending.resolve(PROCESSES);
    });
    await waitFor(() => expect(screen.getByRole("combobox", { name: "应用" })).toBeEnabled());
    await userEvent.setup().click(screen.getByRole("combobox", { name: "应用" }));
    expect(await screen.findByRole("option", { name: "Chrome" })).toBeInTheDocument();
  });

  it("shows a retryable error and reloads", async () => {
    let attempts = 0;
    setupInvoke({
      list_audio_processes: () => {
        attempts += 1;
        if (attempts === 1) throw { message: "读取失败" };
        return PROCESSES;
      },
    });
    const user = userEvent.setup();
    renderWithProviders(<AudioProcessSelect id="proc" label="应用" value={null} onChange={vi.fn()} />);
    expect(await screen.findByText(/读取应用列表失败：读取失败/)).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "应用" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(screen.queryByText(/读取应用列表失败/)).not.toBeInTheDocument());
    expect(screen.getByRole("combobox", { name: "应用" })).toBeEnabled();
  });

  it("shows the empty state when there are no processes", async () => {
    setupInvoke({ list_audio_processes: [] });
    renderWithProviders(<AudioProcessSelect id="proc" label="应用" value={null} onChange={vi.fn()} />);
    expect(await screen.findByText("未检测到正在播放声音的应用。")).toBeInTheDocument();
  });

  it("lists processes, marks active ones, and emits only changed selections", async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    const first = renderWithProviders(<AudioProcessSelect id="proc" label="应用" value={null} onChange={onChange} />);
    const select = screen.getByRole("combobox", { name: "应用" });
    await waitFor(() => expect(select).toBeEnabled());
    await user.click(select);
    expect(await screen.findByRole("option", { name: "Spotify（正在播放）" })).toBeInTheDocument();
    await user.click(screen.getByRole("option", { name: "Chrome" }));
    expect(onChange).toHaveBeenCalledWith("Chrome");
    onChange.mockClear();
    first.unmount();

    renderWithProviders(<AudioProcessSelect id="proc" label="应用" value="Chrome" onChange={onChange} />);
    await waitFor(() => expect(screen.getByRole("combobox", { name: "应用" })).toHaveTextContent("Chrome"));
    await user.click(screen.getByRole("combobox", { name: "应用" }));
    await user.click(await screen.findByRole("option", { name: "Chrome" }));
    expect(onChange).not.toHaveBeenCalled();
    await user.click(screen.getByRole("combobox", { name: "应用" }));
    await user.click(await screen.findByRole("option", { name: "Spotify（正在播放）" }));
    expect(onChange).toHaveBeenCalledWith("Spotify");
  });

  it("shows a configured missing process as a disabled option", async () => {
    const user = userEvent.setup();
    renderWithProviders(<AudioProcessSelect id="proc" label="应用" value="Gone" onChange={vi.fn()} />);
    const select = screen.getByRole("combobox", { name: "应用" });
    await waitFor(() => expect(select).toBeEnabled());
    await user.click(select);
    const missing = await screen.findByRole("option", { name: "原应用不可用" });
    expect(missing).toHaveAttribute("aria-disabled", "true");
  });

  it("refreshes the list from the refresh button and respects disabled", async () => {
    let calls = 0;
    setupInvoke({
      list_audio_processes: () => {
        calls += 1;
        return calls === 1 ? [{ pid: 1, name: "Spotify", active: true }] : [{ pid: 2, name: "Chrome", active: false }];
      },
    });
    const user = userEvent.setup();
    const first = renderWithProviders(<AudioProcessSelect id="proc" label="应用" value={null} onChange={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "刷新应用列表" })).toBeEnabled());
    await user.click(screen.getByRole("button", { name: "刷新应用列表" }));
    await waitFor(() => expect(calls).toBe(2));
    await user.click(screen.getByRole("combobox", { name: "应用" }));
    expect(await screen.findByRole("option", { name: "Chrome" })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    first.unmount();
    renderWithProviders(<AudioProcessSelect id="proc" label="应用" value={null} disabled onChange={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole("combobox", { name: "应用" })).toBeDisabled());
  });
});
