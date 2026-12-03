/**
 * Tests for src/check/parked.ts: parking nameservers and page signatures.
 */

import { describe, it, expect } from "vitest";
import {
  checkParked,
  hasParkingSignature,
  isParkingNameserver,
  PARKED_CONFIDENCE,
  PARKING_NAMESERVER_SUFFIXES,
} from "../src/check/parked.js";
import type { DnsResolver, DnsResult } from "../src/ports/dns.js";

function dnsWithNs(ns: string[] | Error, seen: string[] = []): DnsResolver {
  return {
    resolve: async (): Promise<DnsResult> => ({ status: "ok", addresses: ["93.184.216.34"] }),
    resolveNs: async (domain: string) => {
      seen.push(domain);
      if (ns instanceof Error) throw ns;
      return ns;
    },
  };
}

const NORMAL_PAGE = `<html><head><title>Acme widgets</title></head><body>
  <h1>Acme widgets</h1><p>We build widgets for every workshop.</p></body></html>`;

const PARKED_PAGE = `<html><head><title>acme-old.com</title></head><body>
  <div class="banner">This domain is for sale!</div>
  <a href="/buy">Buy now</a> <p>Related searches: widgets, gadgets, tools</p></body></html>`;

const PARKED_TITLE_PAGE = `<html><head><title>coolname.io is for sale | Make an offer</title></head>
  <body><p>Make an offer today. Secure checkout and fast transfer.</p></body></html>`;

const GODADDY_PARKED = `<html><body><p>This Web page is parked FREE, courtesy of GoDaddy.com.</p></body></html>`;

const PARKING_SCRIPT_PAGE = `<html><head><script src="https://www.parkingcrew.net/assets/lander.js"></script></head>
  <body><div id="target"></div></body></html>`;

/** A long article that quotes the parking phrase as part of its content. */
const ARTICLE_MENTION = `<html><head><title>How we lost our old domain</title></head><body>
  <article><h1>How we lost our old domain</h1>
  <p>Last spring our team forgot to renew the domain that hosted our documentation for
  six years. Within a week of expiry a reseller had picked it up, and every link in our
  README started pointing at a page with a single banner: "This domain is for sale".</p>
  <p>We spent the following month auditing every repository we own. The worst part was
  not the broken links themselves but the fact that they still answered with status 200,
  so none of our link checkers noticed anything. Readers kept landing on the parked page
  and assumed the project had been abandoned, and two downstream packages even removed
  their dependency on us.</p>
  <p>The lessons are simple: put renewals on auto-pay, monitor the registration date of
  every domain you link to, and treat a change of owner as a breaking change. We now run
  a scheduled scan that compares each page with its archived snapshot from the day the
  link was added, which would have caught this within a day instead of a month.</p>
  </article></body></html>`;

describe("isParkingNameserver", () => {
  it("covers the providers named in the requirements", () => {
    for (const p of ["sedoparking.com", "bodis.com", "parkingcrew.net", "above.com", "afternic.com", "dan.com"]) {
      expect(PARKING_NAMESERVER_SUFFIXES).toContain(p);
    }
  });

  it("matches nameserver hosts under a parking provider, case-insensitively with trailing dot", () => {
    expect(isParkingNameserver("ns1.sedoparking.com")).toBe(true);
    expect(isParkingNameserver("NS2.BODIS.COM.")).toBe(true);
    expect(isParkingNameserver("ns1.parkingcrew.net")).toBe(true);
    expect(isParkingNameserver("ns1.above.com")).toBe(true);
    expect(isParkingNameserver("ns1.afternic.com")).toBe(true);
    expect(isParkingNameserver("ns1.dan.com")).toBe(true);
  });

  it("does not match lookalike or unrelated nameservers", () => {
    expect(isParkingNameserver("ns1.notabove.com")).toBe(false);
    expect(isParkingNameserver("ns1.above.com.evil.net")).toBe(false);
    expect(isParkingNameserver("ns-123.awsdns-45.com")).toBe(false);
    expect(isParkingNameserver("dan.cloudflare.com")).toBe(false);
    expect(isParkingNameserver("")).toBe(false);
  });
});

describe("hasParkingSignature", () => {
  it("matches a thin page that says the domain is for sale", () => {
    expect(hasParkingSignature(PARKED_PAGE)).toBe(true);
  });

  it("matches a for-sale title", () => {
    expect(hasParkingSignature(PARKED_TITLE_PAGE)).toBe(true);
  });

  it("matches registrar parking pages", () => {
    expect(hasParkingSignature(GODADDY_PARKED)).toBe(true);
  });

  it("matches pages that load a parking provider's lander script", () => {
    expect(hasParkingSignature(PARKING_SCRIPT_PAGE)).toBe(true);
  });

  it("does not match a normal page", () => {
    expect(hasParkingSignature(NORMAL_PAGE)).toBe(false);
  });

  it("does not match an article that merely mentions the phrase", () => {
    expect(hasParkingSignature(ARTICLE_MENTION)).toBe(false);
  });

  it("does not match a page that only links to a marketplace", () => {
    const html = `<html><body><p>We bought our domain on <a href="https://dan.com/">Dan</a>
      and our logo from a designer.</p></body></html>`;
    expect(hasParkingSignature(html)).toBe(false);
  });

  it("does not match empty input", () => {
    expect(hasParkingSignature("")).toBe(false);
  });

  it("matches a parking frame with a protocol-relative src", () => {
    const html = `<html><body><frameset><frame src="//ww1.sedoparking.com/lander?d=x"></frameset></body></html>`;
    expect(hasParkingSignature(html)).toBe(true);
  });

  it("does not match a parking host that only appears in text or an inline script", () => {
    const html = `<html><head><script>var s = '<script src="https://parkingcrew.net/x.js">';</script></head>
      <body><p>We once used parkingcrew.net for an old domain.</p></body></html>`;
    expect(hasParkingSignature(html)).toBe(false);
  });

  it("matches a German for-sale lander that loads AdSense for domains", () => {
    const html = `<!doctype html><html lang="de" data-adblockkey="MFwwDQYJKoZIhvcNAQEBBQAD">
      <head><title>Diese Website steht zum Verkauf! - example.org</title>
      <link rel="icon" href="//img.sedoparking.com/templates/logos/sedo_logo.png">
      <script src="//www.google.com/adsense/domains/caf.js"></script></head>
      <body><div id="banner">example.org</div><div id="ads"></div></body></html>`;
    expect(hasParkingSignature(html)).toBe(true);
  });

  it("treats a script from www.google.com under /adsense/domains/ as a parking asset", () => {
    const html = `<html><head><title>Example widgets</title>
      <script src="https://www.google.com/adsense/domains/caf.js?abp=1"></script></head>
      <body><h1>Example widgets</h1><p>We build widgets for every workshop.</p></body></html>`;
    expect(hasParkingSignature(html)).toBe(true);
  });

  it("treats an icon or stylesheet from a parking host as a parking asset", () => {
    const icon = `<html><head><title>Example widgets</title>
      <link rel="shortcut icon" href="https://img.sedoparking.com/favicon.ico"></head>
      <body><h1>Example widgets</h1><p>We build widgets for every workshop.</p></body></html>`;
    const sheet = `<html><head><title>Example widgets</title>
      <link rel="stylesheet" href="//img.sedoparking.com/lander.css"></head>
      <body><h1>Example widgets</h1><p>We build widgets for every workshop.</p></body></html>`;
    expect(hasParkingSignature(icon)).toBe(true);
    expect(hasParkingSignature(sheet)).toBe(true);
  });

  it("matches the German for-sale phrase in the title", () => {
    const html = `<html><head><title>Diese Website steht zum Verkauf</title></head>
      <body><p>Kontaktieren Sie uns.</p></body></html>`;
    expect(hasParkingSignature(html)).toBe(true);
  });

  it("does not match a normal page that uses normal AdSense or other Google scripts", () => {
    const html = `<html><head><title>Example widgets</title>
      <link rel="icon" href="https://www.example.com/favicon.ico">
      <link rel="stylesheet" href="https://www.example.com/site.css">
      <script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-1"></script>
      <script src="https://www.google.com/recaptcha/api.js"></script>
      <script src="https://www.example.com/adsense/domains/caf.js"></script></head>
      <body><h1>Example widgets</h1><p>We build widgets for every workshop.</p></body></html>`;
    expect(hasParkingSignature(html)).toBe(false);
  });

  it("does not match a parking host in a link element that is not an icon or stylesheet", () => {
    const html = `<html><head><title>Example widgets</title>
      <link rel="preconnect" href="https://img.sedoparking.com"></head>
      <body><h1>Example widgets</h1><p>We build widgets for every workshop.</p></body></html>`;
    expect(hasParkingSignature(html)).toBe(false);
  });

  it("matches a domain-name subject only when it is a whole host name", () => {
    expect(hasParkingSignature("<p>(coolname.io is for sale)</p>")).toBe(true);
    expect(hasParkingSignature("<p>The domain coolname.io may be for sale.</p>")).toBe(true);
    expect(hasParkingSignature("<p>coolname is for sale</p>")).toBe(false);
  });
});

describe("checkParked", () => {
  it("flags vampire/parked with confidence 0.9 on a parking nameserver", async () => {
    const seen: string[] = [];
    const result = await checkParked(
      { url: "https://docs.acme-old.com/guide", body: NORMAL_PAGE },
      dnsWithNs(["ns1.sedoparking.com", "ns2.sedoparking.com"], seen),
    );
    expect(seen).toEqual(["acme-old.com"]);
    expect(result.candidate).toEqual({ verdict: "vampire", reasonCode: "parked", confidence: 0.9 });
    expect(PARKED_CONFIDENCE).toBe(0.9);
    expect(result.evidence).toEqual({ parkingNs: true, pageSignatureMatch: false });
  });

  it("flags vampire/parked on a page signature", async () => {
    const result = await checkParked(
      { url: "https://acme-old.com/", body: PARKED_PAGE },
      dnsWithNs(["ns1.registrar-servers.com"]),
    );
    expect(result.candidate?.reasonCode).toBe("parked");
    expect(result.evidence).toEqual({ parkingNs: false, pageSignatureMatch: true });
  });

  it("does not flag a normal page with normal nameservers", async () => {
    const result = await checkParked(
      { url: "https://acme.com/", body: NORMAL_PAGE },
      dnsWithNs(["ns1.cloudflare.com"]),
    );
    expect(result.candidate).toBeUndefined();
    expect(result.evidence).toEqual({ parkingNs: false, pageSignatureMatch: false });
  });

  it("does not flag an article mentioning the phrase", async () => {
    const result = await checkParked(
      { url: "https://blog.acme.com/lost-domain", body: ARTICLE_MENTION },
      dnsWithNs(["ns1.cloudflare.com"]),
    );
    expect(result.candidate).toBeUndefined();
  });

  it("treats an NS lookup failure as no NS match, never throwing", async () => {
    const result = await checkParked(
      { url: "https://acme.com/", body: NORMAL_PAGE },
      dnsWithNs(new Error("SERVFAIL")),
    );
    expect(result.candidate).toBeUndefined();
    expect(result.evidence.parkingNs).toBe(false);
  });

  it("still checks the body when the NS lookup fails", async () => {
    const result = await checkParked(
      { url: "https://acme-old.com/", body: PARKED_PAGE },
      dnsWithNs(new Error("SERVFAIL")),
    );
    expect(result.candidate?.reasonCode).toBe("parked");
  });

  it("skips the NS lookup for IP-literal hosts", async () => {
    const seen: string[] = [];
    const result = await checkParked(
      { url: "http://93.184.216.34/page", body: NORMAL_PAGE },
      dnsWithNs(["ns1.sedoparking.com"], seen),
    );
    expect(seen).toEqual([]);
    expect(result.candidate).toBeUndefined();
  });

  it("routes the NS lookup through the scheduler when given one", async () => {
    const hosts: string[] = [];
    const scheduler = {
      async run<T>(host: string, fn: () => Promise<T>): Promise<T> {
        hosts.push(host);
        return fn();
      },
    };
    await checkParked(
      { url: "https://www.acme.co.uk/x", body: NORMAL_PAGE },
      dnsWithNs([]),
      scheduler,
    );
    expect(hosts).toEqual(["acme.co.uk"]);
  });
});
