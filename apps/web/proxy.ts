/**
 * Security headers for every page and API response: a Content Security
 * Policy with a fresh script nonce per request (Next.js reads it from the
 * request's CSP header and puts it on its own scripts), plus Referrer-Policy,
 * X-Content-Type-Options and Permissions-Policy.
 *
 * Next 16 calls this file proxy.ts (it was middleware.ts before).
 */

import { NextResponse, type NextRequest, type ProxyConfig } from "next/server";

/**
 * Scripts: self plus the nonce, never inline. Styles allow inline because
 * React `style` attributes (date-line positions) cannot carry a nonce.
 * Development adds 'unsafe-eval' for the dev server's reloading only.
 */
export function buildCsp(nonce: string, development: boolean): string {
  const script = ["'self'", `'nonce-${nonce}'`, ...(development ? ["'unsafe-eval'"] : [])];
  return [
    "default-src 'self'",
    `script-src ${script.join(" ")}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self' https://raw.githubusercontent.com",
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
    "form-action 'self'",
  ].join("; ");
}

function newNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

export function proxy(request: NextRequest): NextResponse {
  const nonce = newNonce();
  const csp = buildCsp(nonce, process.env.NODE_ENV === "development");

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("content-security-policy", csp);

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set("content-security-policy", csp);
  response.headers.set("referrer-policy", "no-referrer");
  response.headers.set("x-content-type-options", "nosniff");
  response.headers.set("permissions-policy", "camera=(), microphone=(), geolocation=()");
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
} satisfies ProxyConfig;
