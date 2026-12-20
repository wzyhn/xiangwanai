"use client";
import { OwnedRecoveryStatus } from "@/components/owned-recovery-status";

import { useEffect, useState } from "react";
import { Alert, Button } from "tdesign-react";
import { displayError, operationKey, ownedDefinitiveFailure } from "@/lib/api";
import type { Instance, Series } from "@/lib/types";
import { activityHomeVisibility } from "@/lib/activity-home-visibility";
import { useOwnedRecovery } from "./use-owned-recovery";
import { useEditorLeaveGuard } from "./use-editor-leave-guard";

type Pending = { operation: string; body: { home_visible: boolean; expected_version: number } };
export function ActivityHomeVisibility({ instance, series, disabled, onSaved }: {
  instance: Instance; series: Series; disabled: boolean; onSaved: () => Promise<void>;
}) {
  const recovery = useOwnedRecovery(`xiangwan-admin:home-visible:${series.id}:v1`);
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  useEditorLeaveGuard({ dirty: false, pending: !!pending, busy });
  useEffect(() => {
    if (!recovery.ready) { setPending(null); return; }
    if (!recovery.raw) return;
    try {
      const value = JSON.parse(recovery.raw) as Pending;
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value.operation) ||
        typeof value.body.home_visible !== "boolean" || !Number.isSafeInteger(value.body.expected_version) || value.body.expected_version < 1) throw Error();
      setPending(value);
    } catch { recovery.block(); }
  }, [recovery]);
  async function save() {
    if (busy || disabled || !recovery.ready || (!pending && series.status === "archived")) return;
    const request = pending || { operation: operationKey(), body: { home_visible: !series.home_visible, expected_version: series.version } };
    setBusy(true); setMessage("");
    let retained = false;
    try {
      recovery.write(JSON.stringify(request)); retained = true; setPending(request);
      const receipt = await recovery.request<Series>(`/series/${series.id}`, {
        method: "PATCH",
        headers: await recovery.headers(request.operation),
        body: JSON.stringify(request.body),
      });
      const { expected_version, home_visible } = request.body;
      if (receipt?.id !== series.id || receipt.home_visible !== home_visible ||
        (receipt.version !== expected_version && receipt.version !== expected_version + 1)) {
        throw new Error("展示设置回执与原请求不一致。");
      }
      if (!recovery.clear(JSON.stringify(request))) { setMessage("设置已保存，恢复记录待清理，请核对同一操作。"); return; }
      setPending(null);
      setMessage(request.body.home_visible ? "首页展示已开启，请在小程序首页下拉刷新。" : "系列已从首页隐藏，活动发布状态保持不变。");
      try { await onSaved(); } catch { setMessage("设置已保存，但读取失败，请刷新核对。"); }
    } catch (reason) {
      if (retained && ownedDefinitiveFailure(reason) && recovery.clear(JSON.stringify(request))) setPending(null);
      setMessage(displayError(reason) + (retained && !ownedDefinitiveFailure(reason) ? " 原请求已保留，请核对并重试。" : ""));
    } finally { setBusy(false); }
  }
  return <section className="activity-home-visibility" aria-label="小程序首页展示">
    <div className="activity-home-visibility-row">
      <div><h2>小程序首页展示</h2><p>{activityHomeVisibility(instance, series)}</p></div>
      <Button tag="button" type="button" variant="outline" size="small"
        loading={busy} disabled={disabled || busy || !recovery.ready || (!pending && series.status === "archived")}
        onClick={() => void save()}>{busy ? "正在保存…" : pending ? "核对展示设置并重试" : series.home_visible ? "从首页隐藏此系列" : "开启此系列首页展示"}</Button>
    </div>
    <OwnedRecoveryStatus recovery={recovery} />
    {message && <div role="status"><Alert theme={pending ? "warning" : "info"} message={message} /></div>}
  </section>;
}
