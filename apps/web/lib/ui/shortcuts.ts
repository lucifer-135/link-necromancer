/**
 * Pure keyboard-shortcut logic for the scan page (design, Keyboard).
 */

export type Shortcut =
  "focus-file-filter" | "previous-row" | "next-row" | "show-shortcuts" | "close";

export interface KeyInput {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
}

const CHARACTER_SHORTCUTS: Readonly<Record<string, Shortcut>> = {
  "/": "focus-file-filter",
  "[": "previous-row",
  "]": "next-row",
  "?": "show-shortcuts",
};

/**
 * The shortcut for a key press, or undefined. Character shortcuts are ignored
 * in text fields and with Ctrl, Meta or Alt; Escape always closes.
 */
export function shortcutFor(event: KeyInput, targetIsTextField: boolean): Shortcut | undefined {
  if (event.ctrlKey || event.metaKey || event.altKey) return undefined;
  if (event.key === "Escape") return "close";
  if (targetIsTextField) return undefined;
  return Object.prototype.hasOwnProperty.call(CHARACTER_SHORTCUTS, event.key)
    ? CHARACTER_SHORTCUTS[event.key]
    : undefined;
}

export interface FocusTargetLike {
  tagName?: string;
  type?: string;
  isContentEditable?: boolean;
}

const NON_TEXT_INPUT_TYPES = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "hidden",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

/** True for elements where typed characters belong to the field. */
export function isTextField(target: FocusTargetLike | null | undefined): boolean {
  if (!target) return false;
  if (target.isContentEditable === true) return true;
  const tag = (target.tagName ?? "").toUpperCase();
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag === "INPUT") return !NON_TEXT_INPUT_TYPES.has((target.type ?? "text").toLowerCase());
  return false;
}

export interface ShortcutHelpEntry {
  keys: string[];
  context: string;
  action: string;
}

/** The keyboard table from the design, for the shortcut list dialog. */
export const SHORTCUTS: readonly ShortcutHelpEntry[] = [
  {
    keys: ["Tab", "Shift+Tab"],
    context: "Anywhere",
    action: "Move through the page in visual order",
  },
  { keys: ["Up", "Down", "Home", "End"], context: "Ledger", action: "Move focus between rows" },
  {
    keys: ["Enter", "Space"],
    context: "Ledger row",
    action: "Select; on a phone, open the comparison",
  },
  { keys: ["[", "]"], context: "Not in a text field", action: "Select the previous or next row" },
  { keys: ["/"], context: "Not in a text field", action: "Focus the file filter" },
  {
    keys: ["Escape"],
    context: "Sheet, shortcut list, phone comparison",
    action: "Close and return focus",
  },
  { keys: ["?"], context: "Not in a text field", action: "Show this list" },
];
