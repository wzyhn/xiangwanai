import type { RegistrationSettings } from "./types.ts";

export const initialRegistrationSettings: RegistrationSettings = {
  notice_text: "", notice_version: 0, group_join_enabled: false, group_join_hint: "",
};

export function isRegistrationSettings(value: unknown): value is RegistrationSettings {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  return typeof v.notice_text === "string" && Array.from(v.notice_text).length <= 4000 &&
    typeof v.group_join_hint === "string" && Array.from(v.group_join_hint).length <= 500 &&
    !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(v.notice_text + v.group_join_hint) &&
    typeof v.group_join_enabled === "boolean" && Number.isSafeInteger(v.notice_version) && (v.notice_version as number) >= 0;
}
