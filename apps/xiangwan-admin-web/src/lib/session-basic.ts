import { activityTimingIssue } from "./activity-timing.ts";
import { centsToYuan, yuanToCents } from "./money.ts";
import { shanghaiLocalToISOString } from "./time.ts";
import type { Session } from "./types.ts";

export const activityAreas = [
  ["heping", "和平区"],
  ["hexi", "河西区"],
  ["nankai", "南开区"],
  ["hebei", "河北区"],
  ["hedong", "河东区"],
  ["hongqiao", "红桥区"],
  ["wuqing", "武清区"],
  ["dongli", "东丽区"],
  ["binhai", "滨海新区"],
] as const;

export type SessionBasicDraft = {
  title: string;
  registrationStartAt: string;
  registrationEndAt: string;
  sessionStartAt: string;
  sessionEndAt: string;
  capacity: string;
  groupMinimum: string;
  lowStockThreshold: string;
  priceYuan: string;
  deliveryMode: "offline" | "online";
  area: string;
  venueName: string;
  address: string;
  longitude: string;
  latitude: string;
  onlineMode: string;
  onlineCompliant: boolean;
  sortOrder: string;
};

export function sessionLocalTime(value?: string): string {
  if (!value) return "";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  const local = new Date(date.getTime() + 8 * 3600000).toISOString();
  if (local.endsWith(":00.000Z")) return local.slice(0, 16);
  return local.endsWith(".000Z") ? local.slice(0, 19) : local.slice(0, 23);
}

export function sessionBasicDraft(session: Session): SessionBasicDraft {
  return {
    title: session.title,
    registrationStartAt: sessionLocalTime(session.registration_start_at),
    registrationEndAt: sessionLocalTime(session.registration_end_at),
    sessionStartAt: sessionLocalTime(session.session_start_at),
    sessionEndAt: sessionLocalTime(session.session_end_at),
    capacity: session.capacity === undefined ? "" : String(session.capacity),
    groupMinimum: session.group_minimum === undefined ? "" : String(session.group_minimum),
    lowStockThreshold:
      session.low_stock_threshold === undefined ? "" : String(session.low_stock_threshold),
    priceYuan: session.price_cents === undefined ? "" : centsToYuan(session.price_cents),
    deliveryMode: session.delivery_mode || "offline",
    area: session.area || "heping",
    venueName: session.venue_name || "",
    address: session.address || "",
    longitude: session.longitude === undefined ? "" : String(session.longitude),
    latitude: session.latitude === undefined ? "" : String(session.latitude),
    onlineMode: session.online_participation_mode || "",
    onlineCompliant: session.online_participation_compliant === true,
    sortOrder: String(session.sort_order),
  };
}

export function sessionBasicPayload(draft: SessionBasicDraft) {
  const times = [
    draft.registrationStartAt,
    draft.registrationEndAt,
    draft.sessionStartAt,
    draft.sessionEndAt,
  ].map(shanghaiLocalToISOString);
  const timing = activityTimingIssue(draft);
  if (timing) return { error: timing.message, field: timing.field };
  const [registrationStart, registrationEnd, start, end] = times as string[];
  const integer = (value: string) =>
    /^\d+$/.test(value.trim()) && Number.isSafeInteger(Number(value));
  if (
    ![draft.capacity, draft.groupMinimum, draft.lowStockThreshold, draft.sortOrder].every(integer)
  )
    return { error: "人数和排序需要填写有效的整数。" };
  const capacity = Number(draft.capacity),
    minimum = Number(draft.groupMinimum),
    threshold = Number(draft.lowStockThreshold);
  if (
    capacity < 2 ||
    capacity > 2147483647 ||
    minimum < 1 ||
    minimum > capacity ||
    threshold < 1 ||
    threshold >= capacity ||
    Number(draft.sortOrder) > 2147483647
  )
    return { error: "容量至少为 2；成团人数不能超过容量，余量提醒应小于容量。" };
  const price = yuanToCents(draft.priceYuan);
  if (price === null) return { error: "价格按元填写，最多两位小数，例如 9.90。", field: "priceYuan" };
  if (!draft.title.trim() || [...draft.title.trim()].length > 200)
    return { error: "请填写有效的内部场次名称。" };
  if (
    draft.deliveryMode === "offline" &&
    (!activityAreas.some(([code]) => code === draft.area) ||
      !draft.venueName.trim() ||
      !draft.address.trim())
  )
    return { error: "请填写线下活动区域、场地和完整地址。" };
  const longitude = Number(draft.longitude),
    latitude = Number(draft.latitude);
  if (
    draft.deliveryMode === "offline" &&
    (!draft.longitude.trim() ||
      !draft.latitude.trim() ||
      !Number.isFinite(longitude) ||
      !Number.isFinite(latitude) ||
      longitude < -180 ||
      longitude > 180 ||
      latitude < -90 ||
      latitude > 90)
  )
    return { error: "请先选择地图位置，或填写完整的经度和纬度。", field: (!draft.longitude.trim() || !Number.isFinite(longitude) || Math.abs(longitude) > 180) ? "longitude" : "latitude" };
  if (draft.deliveryMode === "online" && (!draft.onlineMode.trim() || !draft.onlineCompliant))
    return { error: "请填写线上参与方式，并确认符合发布要求。" };
  return {
    payload: {
      title: draft.title.trim(),
      registration_start_at: registrationStart,
      registration_end_at: registrationEnd,
      session_start_at: start,
      session_end_at: end,
      capacity,
      group_minimum: minimum,
      low_stock_threshold: threshold,
      price_cents: price,
      delivery_mode: draft.deliveryMode,
      area: draft.deliveryMode === "online" ? "online" : draft.area,
      venue_name: draft.deliveryMode === "offline" ? draft.venueName.trim() : "",
      address: draft.deliveryMode === "offline" ? draft.address.trim() : "",
      longitude: draft.deliveryMode === "offline" ? longitude : null,
      latitude: draft.deliveryMode === "offline" ? latitude : null,
      online_participation_mode: draft.deliveryMode === "online" ? draft.onlineMode.trim() : "",
      online_compliant: draft.deliveryMode === "online" && draft.onlineCompliant,
      sort_order: Number(draft.sortOrder),
    },
  };
}

export type SessionBasicPayload = NonNullable<ReturnType<typeof sessionBasicPayload>["payload"]>;
