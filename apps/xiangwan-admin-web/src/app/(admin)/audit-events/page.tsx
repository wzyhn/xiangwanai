"use client";

import { AdminTDesignTable } from "@/components/admin-tdesign-table";

import { RefreshIcon } from "tdesign-icons-react";
import { Button } from "tdesign-react";
import { useEffect, useRef, useState } from "react";
import { api, displayError } from "@/lib/api";
import { formatShanghaiDateTime } from "@/lib/time";
import type { AuditEventPage } from "@/lib/types";

const pageSize = 50;
const actionLabels: Record<string, string> = {
  "admin.audit_list_read": "查看审计日志",
  "registration.answer_detail_read": "查看单笔问卷答卷",
  "registration.answer_summary_read": "查看问卷摘要",
  "registration.contact_read": "查看报名联系人",
};

export default function AuditEventsPage() {
  const [pageNumber, setPageNumber] = useState(1);
  const [refreshKey, setRefreshKey] = useState(0);
  const [result, setResult] = useState<AuditEventPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const snapshot = useRef<string | null>(null);

  useEffect(() => {
    const request = new AbortController();
    const query = new URLSearchParams({ page: String(pageNumber), page_size: String(pageSize) });
    if (snapshot.current) query.set("as_of", snapshot.current);
    setLoading(true);
    setResult(null);
    setError("");
    void api<AuditEventPage>(`/audit-events?${query}`, { signal: request.signal })
      .then((value) => {
        if (request.signal.aborted) return;
        if (!snapshot.current) snapshot.current = value.as_of;
        setResult(value);
      })
      .catch((reason: unknown) => {
        if (!request.signal.aborted) setError(displayError(reason));
      })
      .finally(() => {
        if (!request.signal.aborted) setLoading(false);
      });
    return () => request.abort();
  }, [pageNumber, refreshKey]);

  function refresh() {
    snapshot.current = null;
    setResult(null);
    setPageNumber(1);
    setRefreshKey((value) => value + 1);
  }

  const loadedPage = result?.page === pageNumber ? result : null;

  return (
    <div className="page-content">
      <section className="panel no-top-margin">
        <div className="panel-head">
          <div>
            <h2>后台审计日志</h2>
            <p>显示操作类型、执行者和目标记录。详细请求内容及敏感字段不会在此展示。</p>
          </div>
          <span className="privacy-badge">仅系统管理员</span>
        </div>
        <div className="filter-row">
          <Button tag="button" type="button" variant="outline" icon={<RefreshIcon aria-hidden="true" />}
            disabled={loading} onClick={refresh}>
            刷新
          </Button>
        </div>
        {error && <div className="inline-message error table-message">{error}</div>}
        <AdminTDesignTable<AuditEventPage["items"][number]>
          rowKey="id"
          data={result?.items ?? []}
          loadingText={loading && !result ? "正在读取审计日志…" : undefined}
          empty={error ? "审计日志读取失败，请重试。" : "当前范围没有审计记录。"}
          columns={[
            { colKey: "occurred_at", title: "时间", cell: ({ row }) => formatShanghaiDateTime(row.occurred_at) },
            { colKey: "action_code", title: "操作类型", cell: ({ row }) => (
                <>
                  <b>{actionLabels[row.action_code] || row.action_code}</b>
                  <small>{row.action_code}</small>
                </>
              ) },
            { colKey: "actor_id", title: "执行者", cell: ({ row }) => <code>{row.actor_id}</code> },
            { colKey: "target_type", title: "目标", cell: ({ row }) => (
                <>
                  <b>{row.target_type}</b>
                  <small><code>{row.target_id}</code></small>
                </>
              ) },
          ]}
        />
        <div className="pagination-row">
          <span aria-live="polite">
            {loadedPage
              ? `共 ${loadedPage.total} 条 · 第 ${pageNumber} / ${Math.max(1, Math.ceil(loadedPage.total / pageSize))} 页`
              : `第 ${pageNumber} 页`}
          </span>
          <div>
            <Button
              tag="button"
              type="button"
              variant="outline"
              disabled={loading || pageNumber <= 1}
              onClick={() => setPageNumber((value) => Math.max(1, value - 1))}
            >
              上一页
            </Button>
            <Button
              tag="button"
              type="button"
              variant="outline"
              disabled={loading || !loadedPage || pageNumber * pageSize >= loadedPage.total}
              onClick={() => setPageNumber((value) => value + 1)}
            >
              下一页
            </Button>
          </div>
        </div>
      </section>
    </div>
  );
}
