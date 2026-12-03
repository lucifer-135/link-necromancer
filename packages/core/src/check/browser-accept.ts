/**
 * The Accept header sent with every page request (the link check, the
 * soft-404 probe, the séance's live fetch and the lock observation). Some
 * servers answer 404 to a request whose Accept does not include text/html
 * (crates.io does), so it reads like a browser's.
 */
export const BROWSER_ACCEPT = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";
