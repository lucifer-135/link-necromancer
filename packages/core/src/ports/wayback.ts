/**
 * WaybackClient port interface.
 */

export interface CdxQueryOptions {
  /** Only include captures with these HTTP status codes. */
  statusFilter?: number[];
  /** Find captures nearest to this date. */
  nearDate?: Date;
  /** Search window in days on each side of nearDate. */
  windowDays?: number;
  /** Only include captures before this date. */
  before?: Date;
  /** Only include captures after this date. */
  after?: Date;
  /** Sort order for returned captures. */
  sort?: "closest" | "newest" | "oldest";
  /** Maximum number of captures to return. */
  limit?: number;
}

export interface CdxCapture {
  timestamp: string; // YYYYMMDDHHmmss
  status: number;
  url: string;
}

export interface CaptureResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

export class RateLimitedError extends Error {
  constructor(public readonly retryAfter: number) {
    super("Rate limited");
    this.name = "RateLimitedError";
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface WaybackClient {
  /** Queries the CDX Server API for captures of the given URL. */
  cdxQuery(url: string, options: CdxQueryOptions): Promise<CdxCapture[]>;
  /**
   * Fetches the raw archived response via the id_ URL:
   * https://web.archive.org/web/<timestamp>id_/<url>
   * Returns status, headers (including Location for 3xx), and body.
   */
  fetchCapture(timestamp: string, url: string): Promise<CaptureResponse>;
}
