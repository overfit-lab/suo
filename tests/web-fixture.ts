import http from "node:http";
import type { TestContext } from "node:test";
import { once } from "node:events";
import assert from "node:assert/strict";
// Swap just the socket destination. No test-only localhost exceptions in production.
export async function webFixture(t: TestContext) {
  const calls: string[] = [];
  const server = http.createServer((req, res) => {
    const path = req.url!;
    calls.push(path);
    res.setHeader("content-type", "text/html; charset=utf-8");
    if (path === "/redirect" || path === "/next") {
      res.writeHead(302, {
        location: path === "/redirect" ? "http://127.0.0.1/priv" : "/B",
      });
      res.end();
      return;
    }
    const price = ({ "/A": 37, "/B": 19, "/C": 28 } as Record<string, number>)[
      path
    ];
    const body = price
      ? `<p>${price}</p>`
      : `<p>列表</p><a href="/B">链接</a><input aria-label="姓名"><button onclick="document.querySelector('p').textContent=document.querySelector('input').value">使用</button><script>const secret='invisible'; document.querySelector('p').textContent='interactive';fetch('http://127.0.0.1/priv').catch(()=>{})</script>`;
    res.end(
      `<html><head><title>${path.slice(1) || "Page"}</title></head><body>${body}</body></html>`,
    );
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const original = http.request;
  t.mock.method(
    http,
    "request",
    (
      url: URL,
      opts: http.RequestOptions,
      cb: (res: http.IncomingMessage) => void,
    ) => {
      assert.equal(url.hostname, "93.184.216.34");
      return original(
        new URL(`http://127.0.0.1:${address.port}${url.pathname}`),
        { ...opts, lookup: undefined },
        cb,
      );
    },
  );
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { url: "http://93.184.216.34", calls };
}
