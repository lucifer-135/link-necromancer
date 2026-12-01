/**
 * HttpClient port interface.
 */

export interface HttpRequestOptions {
  method: "GET" | "HEAD";
  headers?: Record<string, string>;
  redirect: "manual";
  signal?: AbortSignal;
  /**
   * All IP addresses that passed the SSRF guard for this hostname.
   * Required — the production client's lookup callback returns only these IPs.
   * autoSelectFamily is used so both IPv4 and IPv6 work.
   */
  approvedIps: string[];
}

export interface HttpResponse {
  status: number;
  headers: Record<string, string>;
  /** Lazily reads and returns the full body text (up to 2 MB). */
  bodyText(): Promise<string>;
  /** Lazily reads and returns the full body as a Buffer (up to 2 MB). */
  bodyBuffer(): Promise<Buffer>;
}

export interface HttpClient {
  fetch(url: string, options: HttpRequestOptions): Promise<HttpResponse>;
}
