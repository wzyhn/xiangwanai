"use client";

import { useEffect, useRef, useState } from "react";
import { DownloadIcon } from "tdesign-icons-react";
import { Button } from "tdesign-react";
import { apiDownload, displayError, readOperatorIdentity } from "@/lib/api";

export function AnswerExport({
  seriesId,
  instanceId,
  sessionId,
  status,
  disabled,
}: {
  seriesId: string;
  instanceId: string;
  sessionId: string;
  status: string;
  disabled: boolean;
}) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const request = useRef<AbortController | null>(null);
  const scope = `${seriesId}/${instanceId}/${sessionId}/${status}`;
  useEffect(() => {
    setLoading(false);
    setError("");
    setSuccess("");
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [scope]);

  async function download() {
    if (request.current || disabled) return;
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setError("");
    setSuccess("");
    const query = new URLSearchParams({ purpose: "activity_coordination" });
    if (seriesId) query.set("series_id", seriesId);
    if (instanceId) query.set("instance_id", instanceId);
    if (sessionId) query.set("session_id", sessionId);
    if (status) query.set("participation_status", status);
    try {
      const before = await readOperatorIdentity();
      if (controller.signal.aborted) return;
      const blob = await apiDownload(`/registrations/answer-export?${query}`, controller.signal);
      if (!blob.type.startsWith("text/csv")) throw new Error("答卷下载格式异常，请重新导出");
      const after = await readOperatorIdentity();
      if (controller.signal.aborted) return;
      if (before.owner !== after.owner || before.csrf !== after.csrf)
        throw new Error("登录账号已改变，请重新导出");
      const url = URL.createObjectURL(blob),
        link = document.createElement("a");
      link.href = url;
      link.download = "享玩-答卷汇总.csv";
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 0);
      setSuccess("答卷汇总已下载；无匹配记录时仅包含表头。");
    } catch (reason) {
      if (!controller.signal.aborted) setError(displayError(reason));
    } finally {
      if (request.current === controller) {
        request.current = null;
        setLoading(false);
      }
    }
  }
  return (
    <div className="filter-row">
      <Button
        tag="button"
        type="button"
        variant="outline"
        icon={<DownloadIcon aria-hidden="true" />}
        disabled={disabled || loading}
        onClick={() => void download()}
      >
        {loading ? "正在汇总答卷…" : "答卷汇总"}
      </Button>
      <small>
        按当前系列、期次、场次、参与状态导出全部匹配答卷，包含报名人、题目和完整答案。用于活动组织，下载留有审计；不含电话。本页搜索词不参与导出。
      </small>
      {error && (
        <p className="inline-message error" role="alert">
          {error}
        </p>
      )}
      {success && (
        <p className="inline-message" role="status">
          {success}
        </p>
      )}
    </div>
  );
}
