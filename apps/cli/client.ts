export class CliError extends Error {
  status: number;
  code: string;
  retryable: boolean;
  constructor(
    message: string,
    options: { status: number; code?: string; retryable?: boolean },
  ) {
    super(message);
    this.name = "CliError";
    this.status = options.status;
    this.code = options.code ?? "";
    this.retryable = options.retryable ?? false;
  }
}

export interface RequestOptions {
  method?: "GET" | "POST" | "PATCH" | "DELETE";
  query?: Record<string, string | number | undefined>;
  body?: unknown;
  signal?: AbortSignal;
}

export class Client {
  readonly baseUrl: string;
  readonly token: string;

  constructor(baseUrl: string, token: string) {
    this.baseUrl = baseUrl;
    this.token = token;
  }

  url(path: string, query: Record<string, unknown> = {}) {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(query))
      if (value !== undefined) search.set(key, String(value));
    const suffix = search.toString();
    return `${this.baseUrl}/api/v1/${path}${suffix ? "?" + suffix : ""}`;
  }

  headers(extra: Record<string, string> = {}) {
    return {
      authorization: `Bearer ${this.token}`,
      "X-Suo": "1",
      ...extra,
    };
  }

  async request<T = unknown>(
    path: string,
    options: RequestOptions = {},
  ): Promise<T> {
    const method = options.method ?? (options.body ? "POST" : "GET");
    let response: Response;
    try {
      response = await fetch(this.url(path, options.query), {
        method,
        headers: this.headers(
          options.body === undefined
            ? {}
            : { "Content-Type": "application/json" },
        ),
        body:
          options.body === undefined ? undefined : JSON.stringify(options.body),
        signal: options.signal,
      });
    } catch (error) {
      throw new CliError(
        error instanceof Error ? error.message : "无法连接梭的本机服务",
        { status: 0, code: "NETWORK" },
      );
    }
    const data = (await response.json().catch(() => ({}))) as Record<
      string,
      unknown
    >;
    if (!response.ok)
      throw new CliError(
        typeof data.message === "string" ? data.message : "请求失败",
        {
          status: response.status,
          code: typeof data.code === "string" ? data.code : undefined,
          retryable: data.retryable === true,
        },
      );
    return data as T;
  }

  get<T = unknown>(path: string, query?: RequestOptions["query"], signal?: AbortSignal) {
    return this.request<T>(path, { method: "GET", query, signal });
  }

  post<T = unknown>(path: string, body?: unknown, options: Omit<RequestOptions, "method" | "body"> = {}) {
    return this.request<T>(path, { ...options, method: "POST", body });
  }

  events(cursor: number, signal: AbortSignal) {
    return fetch(this.url("events", { cursor }), {
      headers: this.headers(),
      signal,
    });
  }
}
