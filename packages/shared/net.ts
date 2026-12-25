import { lookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import ipaddr from "ipaddr.js";
import { parseHTML } from "linkedom";
import { z } from "zod";
import { transportOf } from "../contracts/models.ts";
import { prefValue, webRoute } from "../contracts/settings.ts";
import { searchProviderIds, searchProviders } from "../contracts/web.ts";
import { htmlToMarkdown } from "./html.ts";
import { resultLimit, textPage } from "./pages.ts";
import { ensure, Problem } from "./primitives.ts";

export interface CredentialReader {
  get(key: string): string | undefined;
}

export const searchService = z.enum(searchProviderIds);
type Service = z.infer<typeof searchService>;

export class Search {
  readonly credentials: CredentialReader;
  constructor(credentials: CredentialReader) {
    this.credentials = credentials;
  }
  key(service: Service) {
    return (
      this.credentials.get("search." + service) ||
      process.env[searchProviders[service].env]
    );
  }
  services() {
    return searchProviderIds.map((id) => ({
      id,
      local: !!this.credentials.get("search." + id),
      environment: !!process.env[searchProviders[id].env],
    }));
  }
  provider(setting: string) {
    if (setting === "auto")
      return searchService.options.find((name) => this.key(name)) ?? "exa";
    ensure(setting !== "off", "Web search is disabled", 403);
    return searchService.parse(setting);
  }
  async query(
    setting: string,
    query: string,
    count: number,
    signal: AbortSignal,
  ) {
    const service = this.provider(setting);
    const key = this.key(service);
    ensure(
      key || service === "exa",
      "Configure a search service key in web settings",
    );
    const headers: Record<string, string> = { Accept: "application/json" };
    let endpoint: string, body: unknown;
    if (service === "tavily") {
      endpoint = "https://api.tavily.com/search";
      headers.Authorization = "Bearer " + key;
      body = { query, max_results: count };
    } else if (service === "brave") {
      endpoint =
        "https://api.search.brave.com/res/v1/web/search?" +
        new URLSearchParams({ q: query, count: String(count) });
      headers["X-Subscription-Token"] = key!;
    } else if (key) {
      endpoint = "https://api.exa.ai/search";
      headers["x-api-key"] = key;
      body = {
        query,
        numResults: count,
        contents: { text: { maxCharacters: 1500 } },
      };
    } else {
      endpoint = "https://mcp.exa.ai/mcp";
      headers.Accept = "application/json, text/event-stream";
      body = {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "web_search_exa",
          arguments: { query, numResults: count },
        },
      };
    }
    if (body) headers["Content-Type"] = "application/json";
    const res = await fetch(endpoint, {
      method: body ? "POST" : "GET",
      headers,
      body: body ? JSON.stringify(body) : undefined,
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(25000)]),
    });
    if (!res.ok) {
      await res.body?.cancel();
      throw new Problem(`Web search failed (HTTP ${res.status})`);
    }
    ensure(res.body, "No response from the search service");
    const raw = (await collect(res.body)).toString();
    let rows: any[];
    if (service === "exa" && !key) {
      const frame = raw.trimStart().startsWith("{")
        ? raw
        : raw
            .split(/\r?\n/)
            .filter(
              (line) => line.startsWith("data:") && line.includes('"result"'),
            )
            .at(-1)
            ?.slice(5);
      ensure(frame, "The search service returned no valid results");
      const payload = JSON.parse(frame);
      ensure(
        !payload.error &&
          !payload.result?.isError &&
          Array.isArray(payload.result?.content),
        "The search service is unavailable; retry later or configure a key",
      );
      rows = payload.result.content.flatMap((part: any) =>
        String(part.text || "")
          .split(/(?=^Title:\s*)/m)
          .map((block) => ({
            title: block.match(/^Title:[ \t]*(.*)/m)?.[1],
            url: block.match(/^URL:[ \t]*(\S+)/m)?.[1],
            text: block
              .replace(/^(Title|URL|ID|Author):.*$/gm, "")
              .replace(/^(Highlights|Text|Summary):/gm, "")
              .trim(),
          })),
      );
    } else {
      const payload = JSON.parse(raw);
      rows =
        service === "brave" ? (payload.web?.results ?? []) : payload.results;
    }
    ensure(Array.isArray(rows), "Unexpected search service response");
    const seen = new Set<string>();
    const results = [];
    for (const row of rows) {
      if (typeof row?.url !== "string" || !URL.canParse(row.url)) continue;
      const url = new URL(row.url);
      url.hash = "";
      if (
        !["https:", "http:"].includes(url.protocol) ||
        url.username ||
        url.password ||
        seen.has(url.href)
      )
        continue;
      seen.add(url.href);
      results.push({
        title: String(row.title ?? "").slice(0, 240),
        url: url.href,
        text: String(row.content ?? row.description ?? row.text ?? "").slice(
          0,
          900,
        ),
        provider: service,
      });
      if (results.length === count) break;
    }
    return results;
  }
}

async function collect(source: AsyncIterable<Uint8Array>) {
  const chunks = [];
  let total = 0;
  for await (const chunk of source) {
    total += chunk.length;
    ensure(total <= 4 * 1024 * 1024, "Web response exceeds 4 MiB");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export function publicUrl(raw: string) {
  ensure(URL.canParse(raw), "Invalid URL");
  const url = new URL(raw);
  ensure(
    ["https:", "http:"].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      url.href.length <= 4096,
    "Only public HTTP(S) URLs without embedded credentials are allowed",
    403,
  );
  return url;
}

export function parseLocalAllowlist(raw?: string): string[] {
  if (!raw) return [];
  return raw
    .split(/[\s,]+/)
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
}

export function matchesLocalAllowlist(
  url: URL,
  allowlist?: string | readonly string[],
): boolean {
  const entries =
    typeof allowlist === "string"
      ? parseLocalAllowlist(allowlist)
      : (allowlist ?? []);
  if (!entries.length) return false;
  const hostname = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const hostWithPort = url.port ? `${hostname}:${url.port}` : hostname;
  for (const entry of entries) {
    if (entry === "*" || entry === hostname || entry === hostWithPort)
      return true;
    if (entry.startsWith("*.")) {
      const suffix = entry.slice(1);
      if (hostname.endsWith(suffix) && hostname.length > suffix.length)
        return true;
    }
  }
  return false;
}

// Resolve once per hop. The socket uses the validated IP; the URL supplies Host and TLS SNI.
export async function requestPage(
  url: URL,
  signal: AbortSignal,
  options: {
    method?: string;
    headers?: Record<string, string>;
    body?: Buffer | string;
    allowPrivate?: boolean;
    localAllowlist?: string | readonly string[];
  } = {},
) {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = await lookup(host, { all: true, verbatim: false });
  const allowPrivate =
    Boolean(options.allowPrivate) ||
    matchesLocalAllowlist(url, options.localAllowlist);
  ensure(
    addresses.length &&
      (allowPrivate ||
        addresses.every((row) => {
          const ip = ipaddr.parse(row.address);
          return (
            ip.range() === "unicast" &&
            (ip.kind() === "ipv4" || (ip.toByteArray()[0] & 224) === 32)
          );
        })),
    "Local, private and reserved addresses are not allowed",
    403,
  );
  signal.throwIfAborted();
  const addr = addresses[0];
  const transport = url.protocol === "https:" ? https : http;
  const response = await new Promise<http.IncomingMessage>(
    (resolve, reject) => {
      const req = transport.request(
        url,
        {
          signal,
          agent: false,
          family: addr.family,
          lookup: (_name, _opts, cb) => cb(null, addr.address, addr.family),
          method: options.method ?? "GET",
          headers: {
            "user-agent": "Suo/1.0",
            "accept-encoding": "gzip, deflate, br",
            ...options.headers,
            host: url.host,
          },
        },
        resolve,
      );
      req.once("error", reject);
      if (options.body) req.end(options.body);
      else req.end();
    },
  );
  const encoding = String(response.headers["content-encoding"] ?? "")
    .toLowerCase()
    .trim();
  const stream =
    encoding === "gzip"
      ? response.pipe(createGunzip())
      : encoding === "br"
        ? response.pipe(createBrotliDecompress())
        : encoding === "deflate"
          ? response.pipe(createInflate())
          : response;
  const body = await collect(stream);
  return { status: response.statusCode!, headers: response.headers, body };
}

export async function webFetch(
  raw: string,
  offset: number,
  signal: AbortSignal,
  options: { localAllowlist?: string | readonly string[] } = {},
) {
  let url = publicUrl(raw);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(20000)]);
  for (let hop = 0; hop <= 5; hop++) {
    const { status, headers, body } = await requestPage(url, deadline, {
      localAllowlist: options.localAllowlist,
    });
    if ([301, 302, 303, 307, 308].includes(status) && headers.location) {
      url = publicUrl(new URL(headers.location, url).href);
      continue;
    }
    ensure(status >= 200 && status < 300, `Web page returned HTTP ${status}`);
    const type = headers["content-type"] ?? "";
    ensure(
      /^(?:text\/|application\/(?:[\w.-]+\+)?(?:json|xml|javascript|xhtml\+xml))/i.test(
        type,
      ),
      "Only text web pages are supported",
    );
    const charset = type.match(/charset=["']?([\w.-]+)/i)?.[1] ?? "utf-8";
    let decoder: TextDecoder;
    try {
      decoder = new TextDecoder(charset);
    } catch {
      decoder = new TextDecoder("utf-8");
    }
    let text = decoder.decode(body);
    let title = "";
    const links = [];
    if (type.includes("html")) {
      const { document } = parseHTML(text);
      title = document.title;
      for (const el of document.querySelectorAll(
        "script,style,noscript,template,svg,head,[hidden]",
      ))
        el.remove();
      for (const el of document.querySelectorAll("a[href]")) {
        const href = el.getAttribute("href")!;
        if (!URL.canParse(href, url)) continue;
        const target = new URL(href, url);
        if (/^https?:$/.test(target.protocol) && target.href.length < 500)
          links.push({
            text: el.textContent?.trim().slice(0, 80),
            url: target.href,
          });
        if (links.length >= 12) break;
      }
      text = htmlToMarkdown(document.body ?? document.documentElement, url);
    }
    const metadata = { url: url.href, title: title.slice(0, 240), links };
    while (links.length && JSON.stringify(metadata).length > resultLimit / 2)
      links.pop();
    return { ...metadata, ...textPage(text, offset, 9000, metadata) };
  }
  throw new Problem("Too many redirects");
}

// Native capabilities are controlled by each ACP adapter. Never fall back to
// another search service on a disabled route, a permission error or a quota error.
export function webPolicy(
  prefs: Record<string, string>,
  backend: string,
  allowWeb?: boolean,
) {
  const pi = transportOf(backend) === "pi";
  const search = pi ? "suo" : webRoute(prefs, backend, "search");
  const browser = pi ? "suo" : webRoute(prefs, backend, "browser");
  return {
    search:
      allowWeb === false || prefValue(prefs, "search.provider") === "off"
        ? "off"
        : search,
    browser:
      allowWeb === false ||
      (browser === "suo" && prefValue(prefs, "web.browser") === "off")
        ? "off"
        : browser,
    fetch:
      allowWeb !== false &&
      prefValue(prefs, "web.fetch") === "on" &&
      (pi || browser === "suo"),
  };
}
