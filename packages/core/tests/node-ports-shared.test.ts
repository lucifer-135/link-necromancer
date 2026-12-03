/**
 * createNodePorts builds every production port from one HTTP client and one
 * scheduler: RDAP requests go through the scheduler the caller passes (the
 * same one it gives the scan), and through the one HTTP client.
 */

import { describe, expect, it } from "vitest";
import { MockAgent } from "undici";
import { createNodePorts } from "../src/node/index.js";
import { Scheduler } from "../src/scheduler/index.js";

describe("createNodePorts sharing", () => {
  it("routes RDAP through the given scheduler and the one HTTP client", async () => {
    const agent = new MockAgent();
    agent.disableNetConnect();
    agent
      .get("https://data.iana.org")
      .intercept({ path: "/rdap/dns.json", method: "GET" })
      .reply(200, JSON.stringify({ services: [[["dev"], ["https://rdap.example-registry.net/"]]] }));
    agent
      .get("https://rdap.example-registry.net")
      .intercept({ path: "/domain/acme.dev", method: "GET" })
      .reply(404, "");

    const hosts: string[] = [];
    const inner = new Scheduler();
    const scheduler = {
      run<T>(host: string, fn: () => Promise<T>): Promise<T> {
        hosts.push(host);
        return inner.run(host, fn);
      },
    };
    const ports = createNodePorts({
      http: { dispatcher: agent },
      dns: {
        resolver: {
          resolve4: async () => ["93.184.216.34"],
          resolve6: async () => [],
          resolveNs: async () => [],
        },
      },
      scheduler,
    });

    expect(await ports.rdap.lookup("acme.dev")).toEqual({ status: "notFound" });
    expect(hosts).toEqual(["iana.org", "example-registry.net"]);
    await agent.close();
  });
});
