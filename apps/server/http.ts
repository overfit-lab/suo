import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { ensure, Problem, type Store } from "../../packages/storage/index.ts";
import { idempotent } from "../../packages/storage/idempotency.ts";

export type AuthKind = "local" | "cli" | "oauth" | "bridge";

export interface ApiRouteOptions {
  auth?: AuthKind;
  idempotent?: boolean;
  status?: number;
}

export interface ApiRequest {
  id: string;
  body: unknown;
  query: Record<string, unknown>;
  cli: boolean;
  req: FastifyRequest;
  reply: FastifyReply;
}

type Handler = (request: ApiRequest) => unknown | Promise<unknown>;

export interface ApiOptions {
  prefix: string;
  cliToken: string;
  store: Store;
}

export interface Api {
  route(
    method: "GET" | "POST" | "PATCH" | "DELETE",
    path: string,
    handler: Handler,
    routeOptions?: ApiRouteOptions,
  ): void;
  pending: Set<string>;
  authorize: typeof authorize;
}

export function authorize(req: FastifyRequest, cliToken: string, kind: AuthKind) {
  if (kind === "oauth" || kind === "bridge") return false;
  const authorization = req.headers.authorization;
  const cli = authorization === `Bearer ${cliToken}`;
  if (kind === "cli") {
    ensure(cli, "请在本地终端执行此操作", 403);
    return true;
  }
  if (authorization !== undefined) {
    ensure(cli, "终端凭据已失效", 401);
    return true;
  }
  if (req.method !== "GET")
    ensure(req.headers["x-suo"] === "1", "缺少请求标识", 403);
  return false;
}

export function createApi(app: FastifyInstance, options: ApiOptions): Api {
  const { prefix, cliToken, store } = options;
  const pending = new Set<string>();

  function route(
    method: "GET" | "POST" | "PATCH" | "DELETE",
    path: string,
    handler: Handler,
    routeOptions: ApiRouteOptions = {},
  ) {
    app.route({
      method,
      url: prefix + path,
      handler: async (req, reply) => {
        const cli = authorize(req, cliToken, routeOptions.auth ?? "local");
        const params = req.params as { id?: string } | undefined;
        const id = typeof params?.id === "string" ? params.id : "";
        const query = (req.query as Record<string, unknown>) ?? {};
        const execute = () =>
          handler({ id, body: req.body, query, cli, req, reply });
        const key = req.headers["idempotency-key"];
        let result: unknown;
        if (
          method !== "GET" &&
          routeOptions.idempotent !== false &&
          typeof key === "string" &&
          key.length > 0
        ) {
          ensure(key.length < 160, "请求编号无效");
          ensure(!pending.has(key), "请求处理中", 409);
          pending.add(key);
          try {
            result = await idempotent(
              store,
              key,
              { method, url: req.url, body: req.body },
              async () => execute(),
            );
          } finally {
            pending.delete(key);
          }
        } else {
          result = await execute();
        }
        if (result === reply) return reply;
        if (routeOptions.status) reply.code(routeOptions.status);
        return result ?? null;
      },
    });
  }

  return { route, pending, authorize };
}

export function asRecord(value: unknown, message: string): Record<string, unknown> {
  ensure(
    value !== null && typeof value === "object" && !Array.isArray(value),
    message,
    400,
  );
  return value as Record<string, unknown>;
}

export { Problem };
