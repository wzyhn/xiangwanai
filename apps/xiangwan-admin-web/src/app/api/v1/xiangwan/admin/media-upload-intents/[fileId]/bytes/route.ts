// External rewrites clone request bodies in Next 16 and truncate at 10 MiB.
// This fixed upload route streams the bytes without buffering a second copy.
// Authentication, CSRF, target ownership and the exact hash stay API-owned.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function PUT(request: Request, context: { params: Promise<{ fileId: string }> }) {
  const { fileId } = await context.params;
  const headers = new Headers({
    "Cache-Control": "private, no-store",
    "Content-Type": "application/json",
  });
  const fail = (status: number, message: string) =>
    Response.json({ code: 10006, message }, { status, headers });
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(fileId) ||
    new URL(request.url).search ||
    request.headers.get("content-type") !== "application/octet-stream" ||
    request.headers.has("content-encoding") ||
    !request.body
  )
    return fail(400, "原文件上传请求无效，请核对同一文件后重试。");
  const length = request.headers.get("content-length");
  if (length && (!/^[1-9][0-9]*$/.test(length) || BigInt(length) > 209715200n))
    return fail(413, "原文件超过可上传大小。");
  // This is the same build-bound origin as next.config.mjs rewrites.
  const configured = process.env.NEXT_PUBLIC_API_ORIGIN;
  let origin: URL;
  try {
    origin = new URL(configured || "");
  } catch {
    return fail(503, "上传服务暂未配置，请稍后重试。");
  }
  if (
    !["https:", "http:"].includes(origin.protocol) ||
    origin.origin !== configured ||
    origin.username ||
    origin.password ||
    origin.pathname !== "/" ||
    origin.search ||
    origin.hash
  )
    return fail(503, "上传服务暂未配置，请稍后重试。");
  const upstreamHeaders = new Headers({
    Accept: "application/json",
    "Content-Type": "application/octet-stream",
  });
  for (const name of [
    "cookie",
    "origin",
    "x-xiangwan-csrf-token",
    "x-request-id",
    "content-length",
  ]) {
    const value = request.headers.get(name);
    if (value !== null) upstreamHeaders.set(name, value);
  }
  try {
    const init: RequestInit & { duplex: "half" } = {
      method: "PUT",
      headers: upstreamHeaders,
      body: request.body,
      duplex: "half",
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(300_000)]),
    };
    const response = await fetch(
      `${origin.origin}/api/v1/xiangwan/admin/media-upload-intents/${fileId}/bytes`,
      init,
    );
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      return fail(502, "上传服务暂时无法确认结果，请保留原请求重试。");
    }
    const type = response.headers.get("content-type");
    if (type) headers.set("Content-Type", type);
    for (const cookie of response.headers.getSetCookie()) headers.append("Set-Cookie", cookie);
    const requestId = response.headers.get("x-request-id");
    if (requestId) headers.set("X-Request-ID", requestId);
    return new Response(response.body, { status: response.status, headers });
  } catch {
    return fail(502, "上传链路暂时中断，请使用同一文件核对原请求，不要重复新建上传。");
  }
}
