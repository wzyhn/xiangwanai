export const dynamic = "force-dynamic";

// A domain-restricted public map-component key, never a server signing secret.
export function GET() {
  const configured = process.env.XIANGWAN_ADMIN_TENCENT_MAP_KEY?.trim() || "";
  const key = /^[A-Za-z0-9-]{20,128}$/.test(configured) ? configured : "";
  return Response.json({ enabled: Boolean(key), key }, { headers: { "Cache-Control": "no-store" } });
}
