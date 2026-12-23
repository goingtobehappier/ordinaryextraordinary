import { lookup as dnsLookup, type LookupAddress, type LookupOptions } from "node:dns";
import http, { type IncomingMessage } from "node:http";
import https from "node:https";
import { BlockList, isIP } from "node:net";

/**
 * 서버에서 외부 ICS를 받아옴. 내부망 접근(SSRF)·대용량·무한 대기를 막고, 짧게 메모리 캐시.
 *
 * SSRF 방어
 *  - http(s)만, 기본 포트(80/443)와 8080/8443만 허용, URL에 계정정보(user:pass@) 금지
 *  - localhost·*.local·*.internal·*.localhost 등 내부 호스트 이름 차단
 *  - IP 리터럴과 DNS 결과 모두 사설·루프백·링크로컬·CGNAT·멀티캐스트·문서용·IPv4 매핑 IPv6 대역 차단
 *  - 검사를 "실제 소켓 연결에 쓰는 DNS 조회(lookup)" 안에서 수행 → 검사 후 다른 IP로 바뀌는 DNS 리바인딩 차단
 *  - 리다이렉트는 수동으로 따라가며 매 hop마다 같은 검사
 */

const TIMEOUT_MS = 10_000;
const MAX_BYTES = 8 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const CACHE_TTL_MS = 5 * 60_000;
const CACHE_MAX = 50;
const ALLOWED_PORTS = new Set(["", "80", "443", "8080", "8443"]);

const cache = new Map<string, { at: number; text: string }>();

export class IcsFetchError extends Error {}

const BLOCKED = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16],
  ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) BLOCKED.addSubnet(net, prefix, "ipv4");
for (const [net, prefix] of [
  ["::", 128], ["::1", 128], ["64:ff9b::", 96], ["64:ff9b:1::", 48], ["100::", 64],
  ["2001:db8::", 32], ["2002::", 16], ["fc00::", 7], ["fe80::", 10], ["fec0::", 10], ["ff00::", 8],
] as const) BLOCKED.addSubnet(net, prefix, "ipv6");

/** 공인 주소가 아니면 true (형식이 이상해도 차단) */
export function isBlockedIp(ip: string): boolean {
  const addr = ip.replace(/^\[|\]$/g, "").replace(/%.*$/, "");
  const v = isIP(addr);
  if (v === 4) return BLOCKED.check(addr, "ipv4");
  if (v === 6) {
    // IPv4 매핑 주소(::ffff:a.b.c.d / ::ffff:7f00:1)는 BlockList가 IPv4 규칙으로 함께 검사함
    return BLOCKED.check(addr, "ipv6");
  }
  return true;
}

const INTERNAL_HOST = /(^|\.)(localhost|local|internal|intranet|lan|home|corp|localdomain)$/i;

/** URL 자체(스킴·포트·계정·호스트 이름·IP 리터럴) 검사. DNS 검사는 safeLookup에서 연결 시점에 */
function assertAllowedUrl(url: URL) {
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new IcsFetchError("http(s) 주소만 사용할 수 있습니다.");
  if (url.username || url.password) throw new IcsFetchError("계정 정보가 포함된 주소는 사용할 수 없습니다.");
  if (!ALLOWED_PORTS.has(url.port)) throw new IcsFetchError("허용되지 않은 포트입니다.");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!host || INTERNAL_HOST.test(host) || !host.includes(".") && !isIP(host)) throw new IcsFetchError("내부 주소는 연동할 수 없습니다.");
  if (isIP(host) && isBlockedIp(host)) throw new IcsFetchError("내부 주소는 연동할 수 없습니다.");
}

/** 소켓 연결용 DNS 조회 — 결과 중 하나라도 내부 대역이면 연결 자체를 거부 */
function safeLookup(
  hostname: string,
  options: LookupOptions,
  callback: (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void,
) {
  dnsLookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err, "", 0);
    const list = addresses as LookupAddress[];
    if (!list.length) return callback(new IcsFetchError("주소를 찾을 수 없습니다. URL을 확인해 주세요."), "", 0);
    if (list.some((a) => isBlockedIp(a.address))) return callback(new IcsFetchError("내부 주소는 연동할 수 없습니다."), "", 0);
    if (options.all) return callback(null, list);
    callback(null, list[0].address, list[0].family);
  });
}

function get(url: URL, signal: AbortSignal): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const mod = url.protocol === "https:" ? https : http;
    const req = mod.request(
      url,
      {
        method: "GET",
        agent: false,
        lookup: safeLookup as unknown as typeof dnsLookup,
        signal,
        headers: { Accept: "text/calendar, text/plain;q=0.9, */*;q=0.5", "User-Agent": "ordinaryextraordinary-calendar/1.0" },
      },
      resolve,
    );
    req.on("error", reject);
    req.end();
  });
}

async function readLimited(res: IncomingMessage): Promise<string> {
  const declared = Number(res.headers["content-length"] ?? 0);
  if (declared > MAX_BYTES) {
    res.destroy();
    throw new IcsFetchError("캘린더 파일이 너무 큽니다(8MB 초과).");
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of res as AsyncIterable<Buffer>) {
    size += chunk.byteLength;
    if (size > MAX_BYTES) {
      res.destroy();
      throw new IcsFetchError("캘린더 파일이 너무 큽니다(8MB 초과).");
    }
    chunks.push(chunk);
  }
  return new TextDecoder("utf-8").decode(Buffer.concat(chunks));
}

export async function fetchIcs(rawUrl: string): Promise<string> {
  const hit = cache.get(rawUrl);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.text;

  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new IcsFetchError("캘린더 주소 형식이 올바르지 않습니다.");
  }
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  try {
    for (let hop = 0; ; hop++) {
      assertAllowedUrl(url);
      const res = await get(url, signal);
      const status = res.statusCode ?? 0;
      const location = res.headers.location;
      if (status >= 300 && status < 400 && location) {
        res.resume();
        if (hop >= MAX_REDIRECTS) throw new IcsFetchError("리다이렉트가 너무 많습니다.");
        url = new URL(location, url);
        continue;
      }
      if (status < 200 || status >= 300) {
        res.resume();
        if (status === 401 || status === 403) throw new IcsFetchError("접근 권한이 없습니다. 공개(비공개 주소 포함) iCal URL인지 확인해 주세요.");
        if (status === 404) throw new IcsFetchError("캘린더를 찾을 수 없습니다(404). URL을 확인해 주세요.");
        throw new IcsFetchError(`캘린더 서버 응답 오류 (${status})`);
      }
      const text = await readLimited(res);
      if (!text.includes("BEGIN:VCALENDAR")) throw new IcsFetchError("iCal(ICS) 형식이 아닙니다. 캘린더의 'iCal 형식 주소'를 붙여 넣어 주세요.");

      if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
      cache.set(rawUrl, { at: Date.now(), text });
      return text;
    }
  } catch (e) {
    if (e instanceof IcsFetchError) throw e;
    if (e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError")) {
      throw new IcsFetchError("캘린더 서버 응답이 너무 느립니다(10초 초과).");
    }
    throw new IcsFetchError("캘린더를 불러오지 못했습니다. URL을 확인해 주세요.");
  }
}
