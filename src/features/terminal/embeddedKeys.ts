import { isMacHost, letterOf } from "@/platform/keymap";
import { usePlatform } from "@/platform/platformInfo";

export type TerminalKeyResult =
  | { kind: "send"; data: string }
  | { kind: "copy" }
  | { kind: "paste" }
  | { kind: "clear" }
  | { kind: "close" }
  | { kind: "find" }
  | { kind: "clearSelection" }
  | { kind: "pass" };

type KeyLike = Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">;

/**
 * Maps a key event in a terminal to what the terminal should do with it. `mouseTracking`: the
 * program running reports mouse events (Claude Code, vim, htop), so a selection may be its own.
 */
export function terminalKeyAction(e: KeyLike, hasSelection: boolean, mouseTracking = false): TerminalKeyResult {
  const { metaKey: meta, ctrlKey: ctrl, altKey: alt, shiftKey: shift } = e;
  if (meta && !ctrl && !alt) {
    const k = e.key.toLowerCase();
    if (k === "c" && !shift) return hasSelection ? { kind: "copy" } : { kind: "pass" };
    if (k === "v" && !shift) return { kind: "paste" };
    if (k === "k" && !shift) return { kind: "clear" };
    if (k === "w" && !shift) return { kind: "close" };
    if (k === "f" && !shift) return { kind: "find" };
    if (e.key === "ArrowLeft") return { kind: "send", data: "\x01" };
    if (e.key === "ArrowRight") return { kind: "send", data: "\x05" };
    if (e.key === "Backspace") return { kind: "send", data: "\x15" };
    return { kind: "pass" };
  }
  if (alt && !ctrl && !meta && !shift) {
    if (e.key === "ArrowLeft") return { kind: "send", data: "\x1bb" };
    if (e.key === "ArrowRight") return { kind: "send", data: "\x1bf" };
    if (e.key === "Backspace") return { kind: "send", data: "\x17" };
    return { kind: "pass" };
  }
  const letter = letterOf(e);
  if (ctrl && !meta && !alt && letter === "C" && hasSelection && !isMacHost()) return { kind: "copy" };
  // Windows terminals paste on plain Ctrl+V; elsewhere it stays ^V (the shell's quoted-insert).
  if (ctrl && !shift && !meta && !alt && letter === "V" && usePlatform.getState().os === "windows") {
    return { kind: "paste" };
  }
  if (ctrl && shift && !meta && !alt) {
    if (letter === "C") {
      if (hasSelection) return { kind: "copy" };
      // A program tracking the mouse keeps its own selection and copies it on ^C (Claude Code's
      // "ctrl+c to copy"); Konsole likewise hands Ctrl+Shift+C over as ^C when it has none.
      return mouseTracking ? { kind: "send", data: "\x03" } : { kind: "pass" };
    }
    if (letter === "V") return { kind: "paste" };
    // New Tab on Windows / Linux (IDEA keymap); plain Ctrl+T still reaches the shell.
    if (letter === "T") return { kind: "pass" };
  }
  if (ctrl && !meta && !alt) {
    // The letter the key types, so Shift doesn't change the control code and AZERTY's Ctrl+Z is ^Z, not ^W.
    if (letter) return { kind: "send", data: String.fromCharCode(letter.charCodeAt(0) - 64) };
    if (e.code === "BracketLeft") return { kind: "send", data: "\x1b" };
    if (e.code === "Backslash") return { kind: "send", data: "\x1c" };
    if (e.code === "BracketRight") return { kind: "send", data: "\x1d" };
    if (e.code === "Space") return { kind: "send", data: "\x00" };
    return { kind: "pass" };
  }
  // Alt+Enter's Esc+Return, which Claude Code and similar TUIs take as a newline rather than
  // submit; Claude Code's /terminal-setup binds the same in VS Code, Zed and Alacritty.
  if (shift && !meta && !ctrl && !alt && e.key === "Enter") return { kind: "send", data: "\x1b\r" };
  if (!meta && !ctrl && !alt && e.key === "Escape") {
    // IDEA's Terminal.Escape: a selection is cleared first.
    return hasSelection && !shift ? { kind: "clearSelection" } : { kind: "send", data: "\x1b" };
  }
  return { kind: "pass" };
}
