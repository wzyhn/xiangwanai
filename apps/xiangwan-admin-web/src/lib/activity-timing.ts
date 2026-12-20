import { shanghaiLocalToISOString } from "./time.ts";

export type ActivityTiming = {
  registrationStartAt: string;
  registrationEndAt: string;
  sessionStartAt: string;
  sessionEndAt: string;
};
export type ActivityTimingField = keyof ActivityTiming;

export function activityTimingIssue(values: ActivityTiming) {
  const fields: ActivityTimingField[] = [
    "registrationStartAt",
    "registrationEndAt",
    "sessionStartAt",
    "sessionEndAt",
  ];
  const labels = ["报名开始", "报名截止", "活动开始", "活动结束"];
  const times = fields.map((field) => shanghaiLocalToISOString(values[field]));
  const missing = times.findIndex((time) => !time);
  if (missing >= 0)
    return {
      field: fields[missing],
      message: `请填写有效的${labels[missing]}时间，时间均为北京时间。`,
    };
  const [registrationStart, registrationEnd, start, end] = times as string[];
  if (registrationStart >= registrationEnd)
    return { field: "registrationEndAt" as const, message: "报名开始时间必须早于报名截止时间。" };
  if (registrationEnd > start)
    return { field: "registrationEndAt" as const, message: "报名截止时间不能晚于活动开始时间。" };
  if (start >= end)
    return { field: "sessionEndAt" as const, message: "活动结束时间必须晚于活动开始时间。" };
  return null;
}

// Explicit operator assistance: only fill blanks, never replace entered times.
export function suggestRegistrationTimes(values: ActivityTiming, now = new Date()) {
  const start = shanghaiLocalToISOString(values.sessionStartAt);
  if (!start || !Number.isFinite(now.getTime()) || Date.parse(start) <= now.getTime())
    return { error: "请先填写晚于当前时间的活动开始时间。" };
  const patch: Partial<ActivityTiming> = {};
  if (!values.registrationStartAt)
    patch.registrationStartAt = new Date(now.getTime() + 8 * 3600000).toISOString().slice(0, 16);
  if (!values.registrationEndAt) patch.registrationEndAt = values.sessionStartAt;
  const issue = activityTimingIssue({
    ...values,
    ...patch,
    sessionEndAt:
      values.sessionEndAt ||
      new Date(Date.parse(start) + 8 * 3600000 + 3600000).toISOString().slice(0, 16),
  });
  if (issue) return { error: issue.message };
  return { patch };
}
