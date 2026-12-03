// Fixture for tests/lint/no-html-injection.test.ts: every line below must be
// reported by the apps/web ESLint block. The root config ignores this file.

export function Bad({ html }: { html: string }) {
  return <div dangerouslySetInnerHTML={{ __html: html }} />;
}

export function writeInner(el: HTMLElement, html: string): void {
  el.innerHTML = html;
}

export function writeOuter(el: HTMLElement, html: string): void {
  el.outerHTML = html;
}

export function writeAdjacent(el: HTMLElement, html: string): void {
  el.insertAdjacentHTML("beforeend", html);
}
