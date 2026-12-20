import type { ConsumerUser, InstanceLeader, LeaderAssignment } from "./types.ts";

export const leaderRoles = [
  ["leader", "本场领队"],
  ["host", "主持人"],
  ["speaker", "分享嘉宾"],
  ["invited_guest", "特邀嘉宾"],
  ["partner", "协办伙伴"],
  ["other", "其他"],
] as const;

export function leaderRoleLabel(role: string, name?: string): string {
  return name || leaderRoles.find(([code]) => code === role)?.[1] || "自定义身份";
}

export function selectedLeader(user: ConsumerUser): InstanceLeader {
  return {
    user_id: user.id,
    nickname: user.nickname,
    avatar_url: user.avatar_url,
    role: "leader",
    description: "",
    tags: [],
    available: true,
  };
}

export function leaderPayload(items: InstanceLeader[]): LeaderAssignment[] {
  return items.map(({ user_id, role, description, tags }) => ({
    user_id,
    role,
    description: description.trim(),
    tags: tags.map((tag) => tag.trim()),
  }));
}

export function validateLeaders(items: LeaderAssignment[]): string {
  if (items.length > 8) return "本场最多添加 8 位领队。";
  const seen = new Set<string>();
  for (const item of items) {
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(item.user_id) ||
      item.user_id === "00000000-0000-0000-0000-000000000000" ||
      seen.has(item.user_id)
    )
      return "请从已有用户中选择，同一用户只能添加一次。";
    seen.add(item.user_id);
    if (
      !leaderRoles.some(([code]) => code === item.role) &&
      !/^custom_[0-9a-f]{32}$/.test(item.role)
    )
      return "请选择本场身份。";
    if (
      Array.from(item.description.trim()).length > 600 ||
      /[\u0000-\u0009\u000b-\u001f\u007f]/.test(item.description)
    )
      return "本场说明最多 600 字，不能包含控制字符。";
    const tags = item.tags.map((tag) => tag.trim());
    if (
      tags.length > 8 ||
      new Set(tags).size !== tags.length ||
      tags.some((tag) => !tag || Array.from(tag).length > 30 || /[\u0000-\u001f\u007f]/.test(tag))
    )
      return "本场标签最多 8 个，每个 1–30 字，不能重复。";
  }
  return "";
}

export function isLeaderDraftList(value: unknown): value is InstanceLeader[] {
  return (
    Array.isArray(value) &&
    value.every(
      (item) =>
        typeof item === "object" &&
        item !== null &&
        typeof item.user_id === "string" &&
        typeof item.nickname === "string" &&
        typeof item.avatar_url === "string" &&
        typeof item.role === "string" &&
        typeof item.description === "string" &&
        Array.isArray(item.tags) &&
        item.tags.every((tag: unknown) => typeof tag === "string") &&
        typeof item.available === "boolean",
    )
  );
}

export function safeAvatarURL(value: string): string {
  if (
    /^\/api\/v1\/xiangwan\/avatars\/(?:[0-9a-f]+\.[a-z0-9]+|legacy\/[0-9a-f-]+\/[0-9a-f-]+)$/.test(
      value,
    )
  )
    return value;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.hash ? value : "";
  } catch {
    return "";
  }
}
