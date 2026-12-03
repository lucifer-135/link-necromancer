import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ShortcutHelp } from "../../components/ShortcutHelp";
import { SHORTCUTS } from "../../lib/ui/shortcuts";

function escape(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

// design.md, Keyboard: every key in the table.
const DESIGN_KEYS = ["Tab", "Shift+Tab", "Up", "Down", "Home", "End", "Enter", "Space", "[", "]", "/", "Escape", "?"];

describe("ShortcutHelp", () => {
  const html = renderToStaticMarkup(<ShortcutHelp open onClose={() => undefined} />);

  it("lists every key from the design as a <kbd>", () => {
    for (const key of DESIGN_KEYS) expect(html, key).toContain(`<kbd`);
    const kbds = [...html.matchAll(/<kbd[^>]*>([^<]*)<\/kbd>/g)].map((m) => m[1]);
    for (const key of DESIGN_KEYS) expect(kbds, key).toContain(escape(key));
  });

  it("shows the context and action of every shortcut", () => {
    for (const s of SHORTCUTS) {
      expect(html).toContain(escape(s.context));
      expect(html).toContain(escape(s.action));
    }
  });

  it("is a labelled dialog with a table and a close button", () => {
    expect(html).toMatch(/<dialog[^>]*aria-labelledby="([^"]+)"/);
    const labelId = html.match(/aria-labelledby="([^"]+)"/)?.[1] ?? "";
    expect(html).toContain(`id="${labelId}"`);
    expect(html).toContain(">Keyboard shortcuts</h2>");
    expect(html).toContain("<table");
    expect(html).toContain('<th scope="col"');
    expect(html).toMatch(/<button[^>]*type="button"[^>]*>Close<\/button>/);
  });

  it("uses no animation or transition classes", () => {
    expect(html).not.toMatch(/animate-|transition|duration-|shadow|gradient|blur/);
  });
});
