import { namedEffect, strongestEffect } from "../policy/effects.ts";
import type { Browser, Page, ElementHandle } from "playwright";
import { z } from "zod";
import { ensure } from "../storage/index.ts";
import { publicUrl, requestPage } from "../shared/net.ts";
import type { Expose } from "./index.ts";
import { readOffset } from "../contracts/memory.ts";

// The function runs inside Chromium. Its result is also checked after consent.
function describe(el: Element) {
  return {
    role: el.getAttribute("role") || el.tagName.toLowerCase(),
    name: (
      el.getAttribute("aria-label") ||
      el.getAttribute("placeholder") ||
      el.textContent ||
      ""
    )
      .trim()
      .slice(0, 80),
    url: el instanceof HTMLAnchorElement ? el.href : "",
    type:
      el instanceof HTMLInputElement ? el.type : el.getAttribute("type") || "",
  };
}

// One disposable profile per run. Subresources use the same pinned transport
// as web_fetch. Chromium has no direct DNS or WebSocket fallback.
export function browserTool(
  expose: Expose,
  signal: AbortSignal,
  interactive: boolean,
  enabled: () => boolean,
  localAllowlist?: () => string | undefined,
) {
  let browser: Browser | undefined, page: Page | undefined;
  let busy = false,
    requests = 0,
    bytes = 0,
    serial = 0;
  let redirect: URL | undefined;
  const controls = new Map<
    number,
    {
      handle: ElementHandle<Element>;
      info: ReturnType<typeof describe>;
      pageUrl: string;
    }
  >();
  const close = async () => {
    const current = browser;
    browser = page = undefined;
    controls.clear();
    await current?.close();
  };
  signal.addEventListener("abort", () => void close().catch(() => {}), {
    once: true,
  });
  async function start() {
    const { chromium } = await import("playwright");
    signal.throwIfAborted();
    try {
      browser = await chromium.launch({
        headless: true,
        args: [
          "--host-resolver-rules=MAP * ~NOTFOUND",
          "--disable-quic",
          "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
          "--disable-background-networking",
          "--disable-extensions",
        ],
      });
    } catch {
      throw new Error(
        "Browser failed to start; check Chromium and required system libraries (npx playwright install --with-deps chromium)",
      );
    }
    if (signal.aborted) {
      await close();
      signal.throwIfAborted();
    }
    const context = await browser!.newContext({
      serviceWorkers: "block",
      acceptDownloads: false,
      permissions: [],
    });
    await context.routeWebSocket("**/*", (ws) => ws.close());
    await context.route("**/*", async (route) => {
      try {
        const req = route.request();
        const method = req.method();
        ensure(
          enabled() && ++requests <= 180 && bytes < 20 * 1024 * 1024,
          "Browser requests are disabled or over the limit",
        );
        ensure(
          interactive || ["GET", "HEAD"].includes(method),
          "Browser only allows read requests in read-only mode",
        );
        ensure(
          !["media", "font", "image"].includes(req.resourceType()),
          "Media resources are skipped",
        );
        const headers = await req.allHeaders();
        const postData =
          !["GET", "HEAD"].includes(method) ? req.postDataBuffer() ?? undefined : undefined;
        const response = await requestPage(
          publicUrl(req.url()),
          AbortSignal.any([signal, AbortSignal.timeout(12000)]),
          {
            method,
            body: postData,
            localAllowlist: localAllowlist?.(),
            headers: Object.fromEntries(
              Object.entries(headers).filter(([k]) =>
                [
                  "accept",
                  "accept-language",
                  "content-type",
                  "user-agent",
                  "cookie",
                  "origin",
                  "referer",
                ].includes(k),
              ),
            ),
          },
        );
        bytes += response.body.length;
        ensure(bytes <= 20 * 1024 * 1024 && enabled(), "Reading is disabled or over the limit");
        const safe: Record<string, string> = {};
        for (const [key, value] of Object.entries(response.headers)) {
          if (
            value &&
            ![
              "connection",
              "transfer-encoding",
              "content-length",
              "content-encoding",
              "alt-svc",
              "upgrade",
              "location",
            ].includes(key)
          )
            safe[key] = Array.isArray(value) ? value.join("\n") : value;
        }
        // Reopen redirects as new navigations so Playwright cannot skip the
        // address check on later hops or forward the previous origin's cookies.
        if (
          response.status >= 300 &&
          response.status < 400 &&
          response.headers.location
        ) {
          ensure(
            req.isNavigationRequest() && req.frame() === page?.mainFrame(),
            "Subresource redirects are not allowed",
          );
          redirect = publicUrl(
            new URL(response.headers.location, req.url()).href,
          );
          await route.fulfill({
            status: 200,
            contentType: "text/html",
            body: "<html><body></body></html>",
          });
          return;
        }
        await route.fulfill({
          status: response.status,
          headers: safe,
          body: response.body,
        });
      } catch {
        await route.abort().catch(() => {});
      }
    });
    page = await context.newPage();
    page.setDefaultTimeout(10000);
    context.on("page", (other) => {
      if (other !== page) void other.close().catch(() => {});
    });
    page.on("dialog", (dialog) => void dialog.dismiss().catch(() => {}));
  }
  expose(
    "browser",
    "Browse public web pages.",
    {
      action: interactive
        ? z
            .enum([
              "open",
              "read",
              "click",
              "fill",
              "scroll",
              "wait",
              "back",
              "close",
            ])
            .describe("open(url); read(offset) returns text, links and refs; click/fill use the latest ref (fill also text); scroll(pixels); wait(ms); back; close")
        : z
            .enum(["open", "read", "scroll", "wait", "close"])
            .describe("open(url); read(offset) returns text; scroll(pixels); wait(ms); close"),
      url: z.string().max(4096).optional().describe("URL"),
      ref: z
        .number()
        .int()
        .positive()
        .optional()
        .describe("Latest element ref"),
      text: z.string().max(2000).optional().describe("Text"),
      pixels: z
        .number()
        .int()
        .min(-5000)
        .max(5000)
        .default(700)
        .describe("Scroll pixels"),
      ms: z
        .number()
        .int()
        .min(1)
        .max(5000)
        .default(500)
        .describe("Wait ms"),
      offset: readOffset(),
    },
    async (a, active) => {
      ensure(!busy, "Operate the same browser sequentially");
      ensure(enabled(), "Browser is closed", 403);
      busy = true;
      const abort = () => void close().catch(() => {});
      active.addEventListener("abort", abort, { once: true });
      try {
        if (a.action === "close") {
          await close();
          return { closed: true };
        }
        if (a.action === "open") {
          redirect = publicUrl(a.url);
          if (!page) await start();
        }
        ensure(page, "Open a web page first");
        if (a.action === "click" || a.action === "fill") {
          const control = controls.get(a.ref);
          ensure(
            control &&
              control.pageUrl === page.url() &&
              JSON.stringify(await control.handle.evaluate(describe)) ===
                JSON.stringify(control.info),
            "Page changed; read it again",
          );
          if (a.action === "click")
            await control.handle.click({ timeout: 5000 });
          else {
            ensure(typeof a.text === "string", "Provide input text");
            await control.handle.fill(a.text, { timeout: 5000 });
          }
        }
        if (a.action === "scroll") await page.mouse.wheel(0, a.pixels);
        if (a.action === "back")
          await page.goBack({ waitUntil: "domcontentloaded" });
        if (a.action === "wait") await page.waitForTimeout(a.ms);
        for (let hop = 0; redirect; hop++) {
          ensure(hop <= 5, "Too many redirects");
          const target: URL = redirect;
          redirect = undefined;
          await page.goto(target.href, {
            waitUntil: "domcontentloaded",
            timeout: 20000,
          });
        }
        await Promise.all(
          [...controls.values()].map((el) => el.handle.dispose()),
        );
        controls.clear();
        const locator = page.locator(
          "a[href]:visible,button:visible,input:visible,textarea:visible,select:visible,[role=button]:visible",
        );
        const n = Math.min(await locator.count(), 36);
        const refs = [];
        for (let i = 0; i < n; i++) {
          const handle = await locator.nth(i).elementHandle({ timeout: 1500 });
          if (!handle) continue;
          const info = await handle.evaluate(describe);
          const ref = ++serial;
          controls.set(ref, { handle, info, pageUrl: page.url() });
          refs.push({ ref, ...info, url: info.url.slice(0, 300) });
        }
        const end = a.offset + 6500;
        const text = await page
          .locator("body")
          .evaluate(
            (el, { offset, end }) =>
              (el as HTMLElement).innerText.slice(offset, end + 1),
            { offset: a.offset, end },
          );
        return {
          url: page.url(),
          title: (await page.title()).slice(0, 200),
          text: text.slice(0, 6500),
          nextOffset: text.length > 6500 ? end : null,
          elements: refs,
        };
      } finally {
        busy = false;
        active.removeEventListener("abort", abort);
      }
    },
    {
      effect: (a) => {
        const action = typeof a.action === "string" ? a.action : "";
        if (action !== "click" && action !== "fill") return "read";
        const ref = typeof a.ref === "number" ? a.ref : 0;
        return strongestEffect([
          namedEffect(controls.get(ref)?.info.name || ""),
          "send",
        ]);
      },
      approval: (a) => {
        const action = typeof a.action === "string" ? a.action : "";
        if (action !== "click" && action !== "fill") return;
        const ref = typeof a.ref === "number" ? a.ref : 0;
        const control = controls.get(ref);
        ensure(control, "Read the page again and choose a valid ref");
        const { name, role, type, url } = control.info;
        ensure(
          type !== "password" && type !== "file",
          "Cannot fill passwords or upload files in the browser",
        );
        return `在 ${control.pageUrl} 中${a.action === "fill" ? "填写" : "点击"}「${name || role}」${url ? " → " + url : ""}`;
      },
    },
  );
}
