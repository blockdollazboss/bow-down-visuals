/**
 * safe-fetch.test.ts — Aikido SAST #7 fix pin.
 *
 * The shared SSRF guard behind vocal-polish + prepare-export-files:
 * http(s) only, IP literals and every DNS answer must be public,
 * redirect hops re-validated before they are fetched. DNS and fetch
 * are injected fakes — no network is touched.
 */
import { describe, it, expect, vi } from "vitest";
import {
  UnsafeUrlError,
  assertPublicHttpUrl,
  fetchPublicUrl,
  isPublicIp,
  type FetchFn,
  type LookupFn,
} from "../safe-fetch";

const PUBLIC_IP = "93.184.216.34"; // example.com's classic public address

const lookupReturning =
  (map: Record<string, string[]>): LookupFn =>
  async (host) => {
    const hit = map[host];
    if (!hit) throw new Error(`getaddrinfo ENOTFOUND ${host}`);
    return hit;
  };

const publicLookup = lookupReturning({
  "cdn.example.com": [PUBLIC_IP],
  "media.example.com": [PUBLIC_IP, "8.8.8.8"],
});

describe("isPublicIp", () => {
  it("accepts ordinary public IPv4 and refuses every non-public family", () => {
    expect(isPublicIp("8.8.8.8")).toBe(true);
    expect(isPublicIp("172.32.0.1")).toBe(true); // just outside 172.16/12
    expect(isPublicIp("100.128.0.1")).toBe(true); // just outside 100.64/10
    for (const ip of [
      "10.0.0.1",
      "172.16.5.4",
      "172.31.255.255",
      "192.168.1.1",
      "127.0.0.1",
      "127.53.0.1",
      "169.254.169.254", // cloud metadata
      "100.64.1.1",
      "0.0.0.0",
      "192.0.0.1",
      "192.0.2.1", // TEST-NET-1
      "198.18.0.1", // benchmarking
      "198.51.100.1", // TEST-NET-2
      "203.0.113.1", // TEST-NET-3
      "224.0.0.1", // multicast
      "240.0.0.1", // reserved
      "255.255.255.255",
    ]) {
      expect(isPublicIp(ip), ip).toBe(false);
    }
  });

  it("classifies IPv6: public globals pass, loopback/link-local/ULA/mapped-private fail", () => {
    expect(isPublicIp("2606:4700:4700::1111")).toBe(true);
    expect(isPublicIp("::ffff:8.8.8.8")).toBe(true); // mapped public v4
    for (const ip of [
      "::1",
      "::",
      "fe80::1",
      "febf::ffff",
      "fc00::1",
      "fd12:3456::1",
      "ff02::1",
      "2001:db8::1", // documentation
      "::ffff:127.0.0.1", // mapped loopback
      "::ffff:10.0.0.5", // mapped private
      "2001::1", // Teredo
    ]) {
      expect(isPublicIp(ip), ip).toBe(false);
    }
    expect(isPublicIp("not-an-ip")).toBe(false);
  });
});

describe("assertPublicHttpUrl", () => {
  it("refuses non-http(s) schemes without consulting DNS", async () => {
    const lookupFn = vi.fn(publicLookup);
    await expect(assertPublicHttpUrl("ftp://cdn.example.com/a.mp3", lookupFn)).rejects.toBeInstanceOf(
      UnsafeUrlError,
    );
    await expect(assertPublicHttpUrl("file:///etc/passwd", lookupFn)).rejects.toBeInstanceOf(
      UnsafeUrlError,
    );
    expect(lookupFn).not.toHaveBeenCalled();
  });

  it("refuses private / loopback / link-local IP literals outright", async () => {
    for (const url of [
      "http://127.0.0.1/admin",
      "http://10.1.2.3/a.mp3",
      "http://169.254.169.254/latest/meta-data",
      "http://[::1]/a.mp3",
      "http://2130706433/a.mp3", // decimal spelling of 127.0.0.1 — URL parser normalizes it
    ]) {
      await expect(assertPublicHttpUrl(url, publicLookup), url).rejects.toBeInstanceOf(
        UnsafeUrlError,
      );
    }
  });

  it("refuses a DNS name that resolves to a private address", async () => {
    const lookupFn = lookupReturning({ "evil.example.com": ["10.1.2.3"] });
    await expect(
      assertPublicHttpUrl("https://evil.example.com/a.mp3", lookupFn),
    ).rejects.toBeInstanceOf(UnsafeUrlError);
  });

  it("refuses a DNS name when ANY answer is private (rebinding hedge)", async () => {
    const lookupFn = lookupReturning({ "mixed.example.com": ["8.8.8.8", "192.168.0.1"] });
    await expect(
      assertPublicHttpUrl("https://mixed.example.com/a.mp3", lookupFn),
    ).rejects.toBeInstanceOf(UnsafeUrlError);
  });

  it("refuses unresolvable and empty-resolving hosts", async () => {
    await expect(
      assertPublicHttpUrl("https://nope.example.com/a.mp3", publicLookup),
    ).rejects.toBeInstanceOf(UnsafeUrlError);
    await expect(
      assertPublicHttpUrl("https://empty.example.com/a.mp3", lookupReturning({ "empty.example.com": [] })),
    ).rejects.toBeInstanceOf(UnsafeUrlError);
  });

  it("accepts a public https URL and returns the parsed URL", async () => {
    const url = await assertPublicHttpUrl("https://cdn.example.com/a.mp3?sig=1", publicLookup);
    expect(url.hostname).toBe("cdn.example.com");
  });
});

describe("fetchPublicUrl", () => {
  it("fetches a normal public URL once, redirects pinned to manual", async () => {
    const calls: string[] = [];
    let seenInit: RequestInit | undefined;
    const fetchFn: FetchFn = async (url, init) => {
      calls.push(url);
      seenInit = init;
      return new Response("audio-bytes", { status: 200 });
    };
    const res = await fetchPublicUrl("https://cdn.example.com/a.mp3", {}, {
      lookupFn: publicLookup,
      fetchFn,
    });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("audio-bytes");
    expect(calls).toEqual(["https://cdn.example.com/a.mp3"]);
    expect(seenInit?.redirect).toBe("manual");
  });

  it("follows a redirect to another public URL after re-validating it", async () => {
    const calls: string[] = [];
    const fetchFn: FetchFn = async (url) => {
      calls.push(url);
      if (url.includes("cdn.example.com")) {
        return new Response(null, {
          status: 302,
          headers: { location: "https://media.example.com/final.mp3" },
        });
      }
      return new Response("audio-bytes", { status: 200 });
    };
    const res = await fetchPublicUrl("https://cdn.example.com/a.mp3", {}, {
      lookupFn: publicLookup,
      fetchFn,
    });
    expect(res.status).toBe(200);
    expect(calls).toEqual([
      "https://cdn.example.com/a.mp3",
      "https://media.example.com/final.mp3",
    ]);
  });

  it("refuses a redirect into a private IP literal — the hop is never fetched", async () => {
    const calls: string[] = [];
    const fetchFn: FetchFn = async (url) => {
      calls.push(url);
      return new Response(null, {
        status: 302,
        headers: { location: "http://169.254.169.254/latest/meta-data" },
      });
    };
    await expect(
      fetchPublicUrl("https://cdn.example.com/a.mp3", {}, { lookupFn: publicLookup, fetchFn }),
    ).rejects.toBeInstanceOf(UnsafeUrlError);
    expect(calls).toEqual(["https://cdn.example.com/a.mp3"]); // only the first, public fetch
  });

  it("refuses a redirect whose target resolves to a private address", async () => {
    const lookupFn = lookupReturning({
      "cdn.example.com": [PUBLIC_IP],
      "evil.example.com": ["172.16.0.9"],
    });
    const fetchFn: FetchFn = async () =>
      new Response(null, {
        status: 301,
        headers: { location: "https://evil.example.com/a.mp3" },
      });
    await expect(
      fetchPublicUrl("https://cdn.example.com/a.mp3", {}, { lookupFn, fetchFn }),
    ).rejects.toBeInstanceOf(UnsafeUrlError);
  });

  it("refuses a non-http(s) URL before any fetch happens", async () => {
    const fetchFn = vi.fn<FetchFn>(async () => new Response("x", { status: 200 }));
    await expect(
      fetchPublicUrl("gopher://cdn.example.com/a", {}, { lookupFn: publicLookup, fetchFn }),
    ).rejects.toBeInstanceOf(UnsafeUrlError);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("gives up on a redirect loop instead of following forever", async () => {
    let count = 0;
    const fetchFn: FetchFn = async () => {
      count++;
      return new Response(null, {
        status: 302,
        headers: { location: "https://cdn.example.com/loop.mp3" },
      });
    };
    await expect(
      fetchPublicUrl("https://cdn.example.com/loop.mp3", {}, { lookupFn: publicLookup, fetchFn }),
    ).rejects.toBeInstanceOf(UnsafeUrlError);
    expect(count).toBe(6); // initial fetch + 5 followed hops, then refusal
  });
});
