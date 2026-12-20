import { api } from "@/lib/api";
import type { CheckinTarget, Page } from "@/lib/types";

const checkinTargetPageSize = 100;

export async function listAllCheckinTargets(): Promise<CheckinTarget[]> {
  const targets: CheckinTarget[] = [];
  const seen = new Set<string>();
  for (let page = 1; ; page += 1) {
    const result = await api<Page<CheckinTarget>>(
      `/checkin-targets?page=${page}&page_size=${checkinTargetPageSize}`,
    );
    if (!Array.isArray(result.items) || !Number.isSafeInteger(result.total) || result.total < 0 || result.items.length > checkinTargetPageSize)
      throw new Error("签到场次列表格式异常，请重新读取。");
    for (const target of result.items) {
      if (!target.session_id || seen.has(target.session_id)) throw new Error("签到场次列表已变化，请重新读取。");
      seen.add(target.session_id);
    }
    targets.push(...result.items);
    if (result.items.length === 0 || targets.length >= result.total) return targets;
  }
}
