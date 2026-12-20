"use client";

import { ActivitySelect } from "@/components/activity-select";
import { useListPosition, cursorPosition } from "@/components/use-list-position";
import { AdminTDesignTable } from "@/components/admin-tdesign-table";

import { ArrowRightIcon, RefreshIcon } from "tdesign-icons-react";
import { Button, Tag } from "tdesign-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { api, ApiError, displayError } from "@/lib/api";
import { formatShanghaiDateTime } from "@/lib/time";
import { formatCentsAsYuan } from "@/lib/money";
import { refundStatusLabel } from "@/lib/refund-display";
import type { RefundCaseItem, RefundQueuePage } from "@/lib/types";

type RefundQueueStatus = RefundQueuePage["status"];
const refundThemes = {
  pending_manual: "warning",
  processing: "primary",
  failed: "danger",
  refunded: "success",
  rejected: "default",
} as const;

const statusTabs: Array<{ status: RefundQueueStatus; label: string }> = [
  { status: "all", label: "全部" },
  { status: "refunded", label: "已退款" },
  { status: "rejected", label: "不予退款" },
  { status: "pending_manual", label: "待人工处理" },
  { status: "processing", label: "处理中" },
  { status: "failed", label: "处理失败" },
];

const reasonLabels: Record<string, string> = {
  hold_expired_after_payment: "支付后名额已过期",
  order_closed_after_payment: "订单关闭后到账",
  session_unavailable_after_payment: "活动场次不可参加",
  user_cancelled: "用户取消报名",
  session_cancelled: "活动场次取消",
  instance_cancelled: "整期活动下架",
  operator_adjustment: "人工更正",
};

export default function RefundsPage() {
  const [status, setStatus] = useState<RefundQueueStatus>("pending_manual");
  const [cursorHistory, setCursorHistory] = useState<string[]>([""]);
  const [pageIndex, setPageIndex] = useState(0);
  const [refreshKey, setRefreshKey] = useState(0);
  const [page, setPage] = useState<RefundQueuePage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const positionReady = useListPosition(
    "refunds",
    { status, cursorHistory, pageIndex },
    (value) => {
      const position = cursorPosition(
        value,
        statusTabs.map((t) => t.status),
      );
      if (position) {
        setStatus(position.status as RefundQueueStatus);
        setCursorHistory(position.cursorHistory);
        setPageIndex(position.pageIndex);
      }
    },
  );
  useEffect(() => {
    if (!positionReady) return;
    const request = new AbortController();
    const query = new URLSearchParams({ status, limit: "50" });
    const cursor = cursorHistory[pageIndex];
    if (cursor) query.set("cursor", cursor);
    setPage(null);
    setLoading(true);
    setError("");
    void api<RefundQueuePage>(`/refund-cases?${query}`, { signal: request.signal })
      .then((value) => {
        if (request.signal.aborted) return;
        if (value.status !== status || !Array.isArray(value.items))
          throw new Error("退款分类与当前选择不匹配，请刷新后重试。");
        setPage(value);
      })
      .catch((reason: unknown) => {
        if (request.signal.aborted) return;
        if (
          reason instanceof ApiError &&
          reason.status === 409 &&
          reason.code === 10005 &&
          pageIndex > 0
        ) {
          setCursorHistory([""]);
          setPageIndex(0);
          setNotice("退款记录已更新，已重新读取第一页，请重新核对。");
        } else setError(displayError(reason));
      })
      .finally(() => {
        if (!request.signal.aborted) setLoading(false);
      });
    return () => request.abort();
  }, [status, cursorHistory, pageIndex, refreshKey, positionReady]);

  function changeStatus(next: RefundQueueStatus) {
    setNotice("");
    setStatus(next);
    setCursorHistory([""]);
    setPageIndex(0);
  }

  function nextPage() {
    const nextCursor = page?.next_cursor;
    if (!nextCursor) return;
    setCursorHistory((current) => [...current.slice(0, pageIndex + 1), nextCursor]);
    setPageIndex((current) => current + 1);
  }

  return (
    <div className="page-content">
      <section className="panel no-top-margin">
        <div className="panel-head">
          <div>
            <h2>退款管理</h2>
            <p>按退款状态核对报名、活动和应退金额；退款处理结果以服务端记录为准。</p>
          </div>
          <span className="privacy-badge">财务权限</span>
        </div>
        <div className="filter-row">
          <div className="target-select">
            <span>处理状态</span>
            <ActivitySelect
              label="处理状态"
              value={status}
              options={statusTabs.map(({ status, label }) => ({ value: status, label }))}
              onChange={(value) => {
                const tab = statusTabs.find((item) => item.status === value);
                if (tab) changeStatus(tab.status);
              }}
            />
          </div>
          <Button
            tag="button"
            type="button"
            variant="outline"
            icon={<RefreshIcon aria-hidden="true" />}
            disabled={loading}
            onClick={() => {
              setNotice("");
              setCursorHistory([""]);
              setPageIndex(0);
              setRefreshKey((value) => value + 1);
            }}
          >
            刷新
          </Button>
        </div>
        {error && <div className="inline-message error table-message">{error}</div>}
        {notice && (
          <div className="inline-message table-message" role="status">
            {notice}
          </div>
        )}
        <AdminTDesignTable<RefundCaseItem>
          rowKey="case_id"
          data={loading ? [] : page?.items ?? []}
          loadingText={loading ? "正在读取退款记录…" : undefined}
          empty={error ? "退款记录读取失败，请重试。" : "当前状态没有退款记录。"}
          columns={[
            { colKey: "instance_title", title: "活动 / 场次", cell: ({ row }) => (
                <>
                  <b>{row.instance_title}</b>
                  <small>{row.series_title} · {row.session_title}</small>
                </>
              ) },
            { colKey: "contact_name", title: "报名人", cell: ({ row }) => (
                <>
                  <b>{row.contact_name || "未留姓名"}</b>
                  <small>{row.contact_phone || "未留号码"}</small>
                </>
              ) },
            { colKey: "reason_code", title: "退款原因", cell: ({ row }) => reasonLabels[row.reason_code] || row.reason_code },
            { colKey: "requested_refund_cents", title: "申请金额", cell: ({ row }) => <b>{formatCentsAsYuan(row.requested_refund_cents)}</b> },
            { colKey: "successful_refund_cents", title: "成功退款金额", cell: ({ row }) => formatCentsAsYuan(row.successful_refund_cents) },
            { colKey: "status", title: "状态", cell: ({ row }) => (
                <Tag size="small" variant="light" theme={refundThemes[row.status] ?? "default"}>{refundStatusLabel(row)}</Tag>
              ) },
            { colKey: "created_at", title: "创建时间", cell: ({ row }) => formatShanghaiDateTime(row.created_at) },
            { colKey: "actions", title: "操作", cell: ({ row }) => (
                <Link className="table-link" href={`/refunds/${row.case_id}`}>
                  退款详情 <ArrowRightIcon />
                </Link>
              ) },
          ]}
        />
        <div className="pagination-row">
          <span>第 {pageIndex + 1} 页</span>
          <div>
            <Button
              tag="button"
              type="button"
              variant="outline"
              disabled={loading || pageIndex === 0}
              onClick={() => setPageIndex((current) => current - 1)}
            >
              上一页
            </Button>
            <Button
              tag="button"
              type="button"
              variant="outline"
              disabled={loading || !page?.next_cursor}
              onClick={nextPage}
            >
              下一页
            </Button>
          </div>
        </div>
      </section>
    </div>
  );
}
