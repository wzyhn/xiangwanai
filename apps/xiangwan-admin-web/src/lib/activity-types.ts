import type { ActivityType, ManagedActivityType } from "./types";

export const activityTypeLabels: Record<ActivityType, string> = {
  ai_roundtable: "AI 圆桌派",
  special_event: "专题活动",
  course: "课程",
  competition: "赛事",
  custom: "自定义活动",
};

export function isActivityTypeCode(value: unknown): value is ActivityType {
  return (
    typeof value === "string" &&
    (Object.hasOwn(activityTypeLabels, value) || /^[0-9a-f]{32}$/.test(value))
  );
}

// Validate before publishing a replacement to the shared display catalogue.
// A TypeScript response annotation cannot protect React from malformed JSON.
export function validateActivityTypeCatalogue(value: unknown): ManagedActivityType[] {
  const invalid = () => new Error("活动类型数据异常，请重试读取。");
  if (!Array.isArray(value)) throw invalid();
  const seen = new Set<string>();
  for (const item of value) {
    if (
      !item ||
      typeof item !== "object" ||
      !isActivityTypeCode(item.code) ||
      seen.has(item.code) ||
      typeof item.name !== "string" ||
      !item.name.trim() ||
      [...item.name].length > 40
    )
      throw invalid();
    seen.add(item.code);
  }
  return value.map((item) => ({ ...item }));
}
