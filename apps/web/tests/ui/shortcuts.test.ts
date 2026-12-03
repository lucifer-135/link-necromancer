import { describe, expect, it } from "vitest";
import { isTextField, SHORTCUTS, shortcutFor } from "../../lib/ui/shortcuts";

describe("shortcutFor", () => {
  it("maps the design keys outside text fields", () => {
    expect(shortcutFor({ key: "/" }, false)).toBe("focus-file-filter");
    expect(shortcutFor({ key: "[" }, false)).toBe("previous-row");
    expect(shortcutFor({ key: "]" }, false)).toBe("next-row");
    expect(shortcutFor({ key: "?", shiftKey: true }, false)).toBe("show-shortcuts");
    expect(shortcutFor({ key: "Escape" }, false)).toBe("close");
  });

  it("ignores the character shortcuts in text fields but still closes on Escape", () => {
    for (const key of ["/", "[", "]", "?"]) expect(shortcutFor({ key }, true)).toBeUndefined();
    expect(shortcutFor({ key: "Escape" }, true)).toBe("close");
  });

  it("ignores keys pressed with Ctrl, Meta or Alt", () => {
    expect(shortcutFor({ key: "/", ctrlKey: true }, false)).toBeUndefined();
    expect(shortcutFor({ key: "[", metaKey: true }, false)).toBeUndefined();
    expect(shortcutFor({ key: "]", altKey: true }, false)).toBeUndefined();
  });

  it("ignores unrelated keys", () => {
    expect(shortcutFor({ key: "a" }, false)).toBeUndefined();
    expect(shortcutFor({ key: "Enter" }, false)).toBeUndefined();
  });
});

describe("isTextField", () => {
  it("treats text inputs, textareas, selects and contenteditable as text fields", () => {
    expect(isTextField({ tagName: "INPUT", type: "text" })).toBe(true);
    expect(isTextField({ tagName: "input", type: "search" })).toBe(true);
    expect(isTextField({ tagName: "INPUT" })).toBe(true);
    expect(isTextField({ tagName: "TEXTAREA" })).toBe(true);
    expect(isTextField({ tagName: "SELECT" })).toBe(true);
    expect(isTextField({ tagName: "DIV", isContentEditable: true })).toBe(true);
  });

  it("does not treat buttons, checkboxes or plain elements as text fields", () => {
    expect(isTextField({ tagName: "INPUT", type: "checkbox" })).toBe(false);
    expect(isTextField({ tagName: "INPUT", type: "radio" })).toBe(false);
    expect(isTextField({ tagName: "BUTTON" })).toBe(false);
    expect(isTextField({ tagName: "LI" })).toBe(false);
    expect(isTextField(null)).toBe(false);
  });
});

describe("SHORTCUTS", () => {
  it("lists every key from the design keyboard table", () => {
    const keys = SHORTCUTS.flatMap((s) => s.keys);
    for (const k of [
      "Tab",
      "Shift+Tab",
      "Up",
      "Down",
      "Home",
      "End",
      "Enter",
      "Space",
      "[",
      "]",
      "/",
      "Escape",
      "?",
    ]) {
      expect(keys).toContain(k);
    }
  });
});
