import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";

export interface UseDebouncedTextOptions {
  /** 持久化文本值：外部变化时在非编辑、无待提交/在途提交时同步到本地。 */
  value: string;
  onCommit: (value: string) => Promise<unknown | null> | unknown;
  debounceMs?: number;
  /** 提交前去掉首尾空白（API Key 用）。 */
  trim?: boolean;
  /** 提交成功后清空本地文本（API Key 用：永不回显已保存密钥）。 */
  resetOnCommit?: boolean;
  /** 是否允许提交空字符串；关闭时空输入直接忽略（API Key 用）。 */
  allowEmptyCommit?: boolean;
  /** Enter 是否提交（单行输入开启，多行关闭）。 */
  commitOnEnter?: boolean;
  disabled?: boolean;
  readOnly?: boolean;
}

export interface DebouncedTextField {
  text: string;
  handleChange: (next: string) => void;
  handleFocus: () => void;
  handleBlur: () => void;
  handleKeyDown: (event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => void;
}

/**
 * 受控文本的防抖提交状态机：输入即更新本地显示，450ms 后提交；失焦/Enter 立即提交；
 * 卸载时冲刷待提交文本；提交失败（返回 `null` 或抛错）保留本地文本供重试。
 */
export function useDebouncedText(options: UseDebouncedTextOptions): DebouncedTextField {
  const {
    value,
    onCommit,
    debounceMs = 450,
    trim = false,
    resetOnCommit = false,
    allowEmptyCommit = true,
    commitOnEnter = true,
    disabled = false,
    readOnly = false,
  } = options;

  const [text, setTextState] = useState(value);
  const textRef = useRef(value);
  const valueRef = useRef(value);
  const lastSentRef = useRef<string | null>(value);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inFlightRef = useRef(false);
  const editingRef = useRef(false);
  const mountedRef = useRef(true);

  const onCommitRef = useRef(onCommit);
  onCommitRef.current = onCommit;
  const optionsRef = useRef({
    debounceMs,
    trim,
    resetOnCommit,
    allowEmptyCommit,
    commitOnEnter,
    disabled,
    readOnly,
  });
  optionsRef.current = {
    debounceMs,
    trim,
    resetOnCommit,
    allowEmptyCommit,
    commitOnEnter,
    disabled,
    readOnly,
  };

  const setText = useCallback((next: string) => {
    textRef.current = next;
    if (mountedRef.current) setTextState(next);
  }, []);

  const runCommit = useCallback(
    (raw: string): Promise<void> => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      const current = optionsRef.current;
      if (current.disabled || current.readOnly) return Promise.resolve();
      const next = current.trim ? raw.trim() : raw;
      if (!current.allowEmptyCommit && next === "") {
        lastSentRef.current = raw;
        return Promise.resolve();
      }
      lastSentRef.current = raw;
      inFlightRef.current = true;
      let outcome: Promise<unknown>;
      try {
        outcome = Promise.resolve(onCommitRef.current(next));
      } catch (error) {
        outcome = Promise.reject(error);
      }
      return outcome
        .then((result) => {
          if (result === null) {
            // 提交失败：保留本地文本，允许失焦/编辑后重试。
            lastSentRef.current = null;
            return;
          }
          if (current.resetOnCommit) {
            lastSentRef.current = "";
            setText("");
          }
        })
        .catch(() => {
          lastSentRef.current = null;
        })
        .finally(() => {
          inFlightRef.current = false;
        });
    },
    [setText],
  );

  const schedule = useCallback(
    (next: string) => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        void runCommit(next);
      }, optionsRef.current.debounceMs);
    },
    [runCommit],
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
        // 切换分区等导致卸载时冲刷尚未提交的文本。
        void runCommit(textRef.current);
      }
    };
  }, [runCommit]);

  useEffect(() => {
    if (value === valueRef.current) return;
    valueRef.current = value;
    if (!editingRef.current && timerRef.current === null && !inFlightRef.current) {
      lastSentRef.current = value;
      setText(value);
    }
  }, [value, setText]);

  const handleChange = useCallback(
    (next: string) => {
      const current = optionsRef.current;
      if (current.disabled || current.readOnly) return;
      setText(next);
      if (current.debounceMs > 0) schedule(next);
      else void runCommit(next);
    },
    [runCommit, schedule, setText],
  );

  const handleFocus = useCallback(() => {
    editingRef.current = true;
  }, []);

  const handleBlur = useCallback(() => {
    editingRef.current = false;
    const current = optionsRef.current;
    if (current.disabled || current.readOnly) return;
    if (timerRef.current !== null) {
      void runCommit(textRef.current);
    } else if (
      textRef.current !== lastSentRef.current &&
      textRef.current !== valueRef.current
    ) {
      void runCommit(textRef.current);
    }
  }, [runCommit]);

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      if (event.nativeEvent.isComposing) return;
      if (event.key === "Escape") {
        if (timerRef.current !== null) {
          clearTimeout(timerRef.current);
          timerRef.current = null;
        }
        lastSentRef.current = valueRef.current;
        setText(valueRef.current);
        return;
      }
      if (event.key === "Enter" && optionsRef.current.commitOnEnter && !event.shiftKey) {
        event.preventDefault();
        void runCommit(textRef.current);
        const target = event.currentTarget;
        if (typeof target.blur === "function") target.blur();
      }
    },
    [runCommit, setText],
  );

  return { text, handleChange, handleFocus, handleBlur, handleKeyDown };
}
