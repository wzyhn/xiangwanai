"use client";

import type { AuthStatus } from "./types";
import { withRequest } from "./request.ts";

type Envelope<T> = {
  code: number;
  message: string;
  data?: T;
};

type PageEnvelope<T> = {
  items: T[];
  page: number;
  page_size: number;
  total: number;
};

export class ApiError extends Error {
  readonly status: number;
  readonly code: number;
  readonly data: unknown;

  constructor(status: number, body: Envelope<unknown>) {
    super(body.message || "请求失败");
    this.name = "ApiError";
    this.status = status;
    this.code = body.code;
    this.data = body.data;
  }
}

const csrfCookieName = "__Host-xiangwan_admin_csrf";
const adminSessionInvalidCode = 30602;

function csrfToken(): string {
  if (typeof document === "undefined") return "";
  for (const pair of document.cookie.split(";")) {
    const [rawName, ...rawValue] = pair.trim().split("=");
    if (rawName === csrfCookieName) return decodeURIComponent(rawValue.join("="));
  }
  return "";
}

function isUnsafe(method: string): boolean {
  return !["GET", "HEAD", "OPTIONS"].includes(method.toUpperCase());
}

function redirectExpiredAdminSession(): void {
  if (typeof window === "undefined" || window.location.pathname === "/login") return;
  const currentPath = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  const returnTo = currentPath.length <= 512 ? currentPath : "/activities";
  window.location.replace(
    `/login?reason=session_expired&return_to=${encodeURIComponent(returnTo)}`,
  );
}

export async function api<T>(path: string, init: RequestInit = {}, timeoutMs = 20_000): Promise<T> {
  const method = init.method || "GET";
  const headers = new Headers(init.headers);
  headers.set("Accept", "application/json");
  if (isUnsafe(method)) {
    headers.set("Content-Type", "application/json");
    const csrf = csrfToken();
    if (csrf && !headers.has("X-Xiangwan-CSRF-Token")) headers.set("X-Xiangwan-CSRF-Token", csrf);
  }
  return withRequest(
    `/api/v1/xiangwan/admin${path}`,
    {
      ...init,
      method,
      headers,
      credentials: "include",
      cache: "no-store",
    },
    async (response) => {
      let body: Envelope<T>;
      try {
        body = (await response.json()) as Envelope<T>;
      } catch {
        throw new Error("服务返回了无法识别的响应");
      }
      if (!response.ok || body.code !== 0 || body.data === undefined) {
        const error = new ApiError(response.status, body as Envelope<unknown>);
        if (error.status === 401 && error.code === adminSessionInvalidCode) {
          redirectExpiredAdminSession();
        }
        throw error;
      }
      return body.data;
    },
    timeoutMs,
  );
}

// Bind an operation to the authenticated session without storing its secret.
// A changed session between this read and the write is rejected by the existing
// server-side CSRF digest check because the write carries this captured token.
let identityFlight: { csrf: string; promise: Promise<{ owner: string; csrf: string }> } | undefined;
export function readOperatorIdentity(): Promise<{ owner: string; csrf: string }> {
  const csrf = csrfToken();
  if (identityFlight?.csrf === csrf) return identityFlight.promise;
  const promise = api<AuthStatus>("/auth/status", {}, 10_000)
    .then((auth) => {
      if (!csrf || csrf !== csrfToken() || !auth.authenticated || !auth.principal_id)
        throw new Error("登录状态已改变，请重新登录并核对原操作。");
      return { owner: auth.principal_id, csrf };
    })
    .finally(() => {
      if (identityFlight?.promise === promise) identityFlight = undefined;
    });
  identityFlight = { csrf, promise };
  return promise;
}

// Read-only requests can still return private data from a session that ended in flight.
export async function readAsOperator<T>(
  signal: AbortSignal,
  read: (identity: { owner: string; csrf: string }) => Promise<T>,
): Promise<T> {
  signal.throwIfAborted();
  const before = await readOperatorIdentity();
  signal.throwIfAborted();
  const value = await read(before);
  signal.throwIfAborted();
  const after = await readOperatorIdentity();
  signal.throwIfAborted();
  if (before.owner !== after.owner || before.csrf !== after.csrf)
    throw new Error("登录状态已改变，请重新读取。");
  return value;
}

export async function ownedOperationHeaders(owner: string, operation: string): Promise<Headers> {
  const current = await readOperatorIdentity();
  if (!owner || current.owner !== owner)
    throw new Error("登录账号已改变，请使用原账号核对操作。原请求仍保留。");
  const headers = new Headers(operationHeaders(operation));
  headers.set("X-Xiangwan-CSRF-Token", current.csrf);
  return headers;
}

export function ownedDefinitiveFailure(error: unknown): boolean {
  // A rejected current session cannot settle an earlier unknown write.
  return (
    definitiveFailure(error) && error instanceof ApiError && ![401, 403].includes(error.status)
  );
}

// apiDownload keeps binary/text exports on the same authenticated admin
// session. The response is kept in browser memory only; callers decide when
// to create a temporary object URL and never persist export data.
export async function apiDownload(
  path: string,
  signal?: AbortSignal,
  timeoutMs = 60_000,
): Promise<Blob> {
  const headers = new Headers({ Accept: "text/csv, application/json" });
  const csrf = csrfToken();
  if (csrf) headers.set("X-Xiangwan-CSRF-Token", csrf);
  return withRequest(
    `/api/v1/xiangwan/admin${path}`,
    {
      method: "GET",
      signal,
      headers,
      credentials: "include",
      cache: "no-store",
    },
    async (response) => {
      if (!response.ok) {
        let body: Envelope<unknown> = { code: response.status, message: "请求失败" };
        try {
          body = (await response.json()) as Envelope<unknown>;
        } catch {
          // Keep the status-based error below when an upstream response is not JSON.
        }
        const error = new ApiError(response.status, body);
        if (error.status === 401 && error.code === adminSessionInvalidCode) {
          redirectExpiredAdminSession();
        }
        throw error;
      }
      return response.blob();
    },
    timeoutMs,
  );
}

// apiUpload sends multipart form data with the same session, CSRF, and
// envelope handling as api(). The browser sets the multipart boundary, so no
// Content-Type is assigned here.
export async function apiUpload<T>(
  path: string,
  form: FormData,
  requestHeaders?: HeadersInit,
): Promise<T> {
  const headers = new Headers(requestHeaders);
  headers.set("Accept", "application/json");
  headers.delete("Content-Type");
  // A caller that just checked its owner must keep that session's CSRF token.
  // Re-reading a different tab's new cookie could upload as a different owner.
  if (!headers.has("X-Xiangwan-CSRF-Token")) {
    const csrf = csrfToken();
    if (csrf) headers.set("X-Xiangwan-CSRF-Token", csrf);
  }
  return withRequest(
    `/api/v1/xiangwan/admin${path}`,
    {
      method: "POST",
      headers,
      body: form,
      credentials: "include",
      cache: "no-store",
    },
    async (response) => {
      let body: Envelope<T>;
      try {
        body = (await response.json()) as Envelope<T>;
      } catch {
        throw new Error("服务返回了无法识别的响应");
      }
      if (!response.ok || body.code !== 0 || body.data === undefined) {
        const error = new ApiError(response.status, body as Envelope<unknown>);
        if (error.status === 401 && error.code === adminSessionInvalidCode) {
          redirectExpiredAdminSession();
        }
        throw error;
      }
      return body.data;
    },
    60_000,
  );
}

// Exact-byte review uploads use a private PUT intent route. The request body
// is the browser File itself; no filename or arbitrary metadata is submitted.
export async function apiBinaryUpload<T>(
  path: string,
  file: Blob,
  requestHeaders?: HeadersInit,
): Promise<T> {
  const headers = new Headers(requestHeaders);
  headers.set("Accept", "application/json");
  headers.set("Content-Type", "application/octet-stream");
  if (!headers.has("X-Xiangwan-CSRF-Token")) {
    const csrf = csrfToken();
    if (csrf) headers.set("X-Xiangwan-CSRF-Token", csrf);
  }
  return withRequest(
    `/api/v1/xiangwan/admin${path}`,
    {
      method: "PUT",
      headers,
      body: file,
      credentials: "include",
      cache: "no-store",
    },
    async (response) => {
      let body: Envelope<T>;
      try {
        body = (await response.json()) as Envelope<T>;
      } catch {
        throw new Error("服务返回了无法识别的响应");
      }
      if (!response.ok || body.code !== 0 || body.data === undefined) {
        const error = new ApiError(response.status, body as Envelope<unknown>);
        if (error.status === 401 && error.code === adminSessionInvalidCode) {
          redirectExpiredAdminSession();
        }
        throw error;
      }
      return body.data;
    },
    300_000,
  );
}

export async function allPages<T>(
  path: string,
  init: RequestInit = {},
): Promise<{ items: T[]; total: number }> {
  const pageSize = 100;
  const separator = path.includes("?") ? "&" : "?";
  const first = await api<PageEnvelope<T>>(`${path}${separator}page=1&page_size=${pageSize}`, init);
  const items = [...first.items];
  let total = first.total;
  let page = 2;
  while (items.length < total) {
    const next = await api<PageEnvelope<T>>(
      `${path}${separator}page=${page}&page_size=${pageSize}`,
      init,
    );
    if (next.items.length === 0) throw new Error("服务返回了不完整的分页结果");
    items.push(...next.items);
    total = Math.max(total, next.total);
    page += 1;
  }
  return { items, total };
}

export function operationKey(): string {
  return crypto.randomUUID();
}

export function operationHeaders(key: string): HeadersInit {
  return { "Idempotency-Key": key };
}

export function displayError(error: unknown): string {
  if (error instanceof ApiError) {
    const fallbackByStatus: Record<number, string> = {
      400: "提交内容有误，请检查后重试",
      401: "登录状态已过期，请重新登录",
      403: "当前账号没有此操作权限",
      404: "相关内容不存在或已下线",
      409: "内容已更新，请刷新后重试",
      429: "操作过于频繁，请稍后再试",
    };
    const technical =
      /\b(postgresql|redis|oidc|pkce|principal|series|instance|session|registration|checkin|coupon|order|idempotency|runtime|token|api|grant|generation)\b|internal server error|service unavailable|invalid|failed|not found|conflict|unavailable/i;
    if (/[\u3400-\u9fff]/u.test(error.message) && !technical.test(error.message)) {
      return error.message;
    }
    return fallbackByStatus[error.status] || "服务暂时开小差，请稍后重试";
  }
  if (error instanceof Error && /[\u3400-\u9fff]/u.test(error.message)) return error.message;
  return "请求失败，请稍后重试";
}

export function definitiveFailure(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.status >= 400 &&
    error.status < 500 &&
    ![408, 425, 429].includes(error.status)
  );
}
