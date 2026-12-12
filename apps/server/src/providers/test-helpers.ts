import { spyOn } from "bun:test";
import type { LookupAddress, LookupAllOptions } from "node:dns";
import * as dnsModule from "node:dns/promises";

export { asTestFetch } from "@nakama/core/channel-test-helpers";

const dns: {
  lookup(hostname: string, options: LookupAllOptions): Promise<LookupAddress[]>;
} = dnsModule;

/**
 * Gives each host name a public address. A test that mocks `fetch` for a
 * public host then passes on a machine with no DNS.
 */
export function stubDnsLookup() {
  return spyOn(dns, "lookup").mockResolvedValue([
    { address: "203.0.113.10", family: 4 },
  ]);
}

export function streamFromChunks(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();

  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }

      controller.close();
    },
  });
}
