// The deadline covers both receiving headers and consuming the response body.
// A timed-out write has an unknown outcome; callers must retain its operation key.
export class RequestTimeoutError extends Error {
  constructor() {
    super("请求等待超时，请检查网络后重试；已提交的操作请先核对原结果。");
    this.name = "RequestTimeoutError";
  }
}

export async function withRequest<T>(
  input: RequestInfo | URL,
  init: RequestInit,
  consume: (response: Response) => Promise<T>,
  timeoutMs = 20_000,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancel: (() => void) | undefined;
  try {
    const stopped = new Promise<never>((_, reject) => {
      const stop = (reason: unknown) => {
        controller.abort(reason);
        reject(reason);
      };
      cancel = () => stop(init.signal?.reason ?? new DOMException("Aborted", "AbortError"));
      if (init.signal?.aborted) { cancel(); return; }
      init.signal?.addEventListener("abort", cancel, { once: true });
      timer = setTimeout(() => stop(new RequestTimeoutError()), timeoutMs);
    });
    const result = Promise.resolve().then(async () => {
      if (controller.signal.aborted) throw controller.signal.reason;
      const response = await fetch(input, { ...init, signal: controller.signal });
      return consume(response);
    });
    return await Promise.race([result, stopped]);
  } finally {
    clearTimeout(timer);
    if (cancel) init.signal?.removeEventListener("abort", cancel);
  }
}

export function requestJSON<T>(input: RequestInfo | URL, init: RequestInit = {}): Promise<T> {
  return withRequest(input, init, async response => {
    if (!response.ok) throw new Error("内容暂时无法读取，请稍后重试。");
    return response.json() as Promise<T>;
  });
}
