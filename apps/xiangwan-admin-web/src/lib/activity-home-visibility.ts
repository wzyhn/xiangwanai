import type { Instance, Series } from "./types";

// Publication and Series homepage exposure are separate facts. Never label a
// successful publication as a successful homepage appearance on its own.
export function activityHomeVisibility(instance: Instance, series?: Series): string {
  if (!series) return "首页展示状态待读取";
  if (series.status === "archived") return "系列已归档，首页不展示";
  if (!series.home_visible) return "系列已关闭首页展示";
  if (instance.status === "draft") return "草稿尚未发布，首页不展示";
  if (instance.status === "pending_publish") return "待发布，首页暂不展示";
  if (instance.status === "archived") return "活动已归档，首页不展示";
  if (series.current_instance_id !== instance.id) return "同系列首页正在展示其他期次";
  return "已进入首页展示范围";
}
