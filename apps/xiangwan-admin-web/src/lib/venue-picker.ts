import { activityAreas } from "./session-basic.ts";
import type { Session } from "./types.ts";

export type VenueSelection = {
  venueName: string;
  address: string;
  longitude: string;
  latitude: string;
  area?: string;
};

export const tencentPickerOrigin = "https://apis.map.qq.com";
// The official entry redirects to Tencent's component host.
export const tencentPickerMessageOrigins = new Set([tencentPickerOrigin, "https://mapapi.qq.com"]);

function coordinatesValid(lng: number, lat: number): boolean {
  return Number.isFinite(lng) && Number.isFinite(lat) && Math.abs(lng) <= 180 && Math.abs(lat) <= 90;
}

export function parseVenueCoordinates(input: string): Pick<VenueSelection, "longitude" | "latitude"> | null {
  if (input.length > 160) return null;
  // A trailing separator must not silently become latitude zero.
  const number = "([+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+))";
  const plain = new RegExp(`^\\s*${number}\\s*[,，\\s]\\s*${number}\\s*$`).exec(input);
  const labelled = new RegExp(`^\\s*经度\\s*[:：]?\\s*${number}\\s*[,，;；\\s]+纬度\\s*[:：]?\\s*${number}\\s*$`).exec(input);
  const match = plain || labelled;
  if (!match || !coordinatesValid(Number(match[1]), Number(match[2]))) return null;
  return { longitude: String(Number(match[1])), latitude: String(Number(match[2])) };
}

export function parseTencentVenue(value: unknown): VenueSelection | null {
  if (!value || typeof value !== "object") return null;
  const data = value as Record<string, unknown>;
  const point = data.latlng as Record<string, unknown> | undefined;
  if (data.module !== "locationPicker" || !point || typeof point.lng !== "number" || typeof point.lat !== "number" ||
    !coordinatesValid(point.lng, point.lat) || typeof data.poiname !== "string" || typeof data.poiaddress !== "string") return null;
  const venueName = data.poiname.trim(), address = data.poiaddress.trim();
  if (!venueName || [...venueName].length > 200 || !address || [...address].length > 500 || /[\r\n\u0000]/.test(venueName + address)) return null;
  const area = activityAreas.find(([, name]) => address.includes(name))?.[0];
  return { venueName, address, longitude: String(point.lng), latitude: String(point.lat), ...(area ? { area } : {}) };
}

export function savedVenues(sessions: Session[]): VenueSelection[] {
  const result = new Map<string, VenueSelection>();
  for (const session of sessions) {
    if (session.delivery_mode !== "offline" || !session.venue_name?.trim() || !session.address?.trim() ||
      typeof session.longitude !== "number" || typeof session.latitude !== "number" || !coordinatesValid(session.longitude, session.latitude)) continue;
    const item = { venueName: session.venue_name.trim(), address: session.address.trim(),
      longitude: String(session.longitude), latitude: String(session.latitude), area: session.area };
    const key = JSON.stringify([item.venueName, item.address, item.longitude, item.latitude]);
    if (!result.has(key)) result.set(key, item);
  }
  return [...result.values()];
}

export function mapPickerUrl(key: string, longitude: string, latitude: string): string {
  const url = new URL("/tools/locpicker", tencentPickerOrigin);
  url.searchParams.set("search", "1");
  url.searchParams.set("type", "1");
  url.searchParams.set("key", key);
  url.searchParams.set("referer", "xiangwanai-admin");
  const valid = longitude.trim() && latitude.trim() && coordinatesValid(Number(longitude), Number(latitude));
  // This is a map viewport, never a default value written to an activity.
  url.searchParams.set("coord", valid ? `${latitude},${longitude}` : "39.085,117.2");
  url.searchParams.set("coordtype", "5");
  return url.href;
}
