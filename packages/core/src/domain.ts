/**
 * Registrable domains (eTLD+1), the one place core asks the Public Suffix
 * List. Two scopes:
 *
 * - `registrableDomain`: private suffixes count as public, so
 *   `alice.github.io` and `bob.github.io` are different sites. Use it to
 *   decide whether two URLs belong to the same site (redirects, fix targets,
 *   vampire domains).
 * - `icannRegistrableDomain`: ICANN suffixes only, so `foo.herokuapp.com`
 *   gives `herokuapp.com`. This is the name a registry knows: use it for
 *   RDAP, NS lookups and the Scheduler's per-host key.
 *
 * Both fall back to the bare hostname for IP literals and names without a
 * registrable domain. Pure: no Node built-ins.
 */

import { getDomain } from "tldts";

/** Lowercased hostname without IPv6 brackets or a trailing dot. */
export function bareHostname(hostname: string): string {
  let h = hostname.toLowerCase();
  if (h.startsWith("[") && h.endsWith("]")) h = h.slice(1, -1);
  if (h.endsWith(".")) h = h.slice(0, -1);
  return h;
}

/**
 * The registrable domain of `hostname`, or undefined for IP literals and
 * names that have none (single labels, bare public suffixes).
 */
export function registrableDomainOf(
  hostname: string,
  options: { privateSuffixes: boolean },
): string | undefined {
  const h = bareHostname(hostname);
  if (h === "") return undefined;
  return getDomain(h, { allowPrivateDomains: options.privateSuffixes }) ?? undefined;
}

/** eTLD+1 with private suffixes treated as public; falls back to the hostname. */
export function registrableDomain(hostname: string): string {
  return registrableDomainOf(hostname, { privateSuffixes: true }) ?? bareHostname(hostname);
}

/** eTLD+1 under ICANN suffixes only; falls back to the hostname. */
export function icannRegistrableDomain(hostname: string): string {
  return registrableDomainOf(hostname, { privateSuffixes: false }) ?? bareHostname(hostname);
}

/** `registrableDomain` of an http(s) URL's host; null when it does not parse. */
export function urlRegistrableDomain(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  if (u.hostname === "") return null;
  return registrableDomain(u.hostname);
}
