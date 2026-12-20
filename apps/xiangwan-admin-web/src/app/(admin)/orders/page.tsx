"use client";

import { ActivitySelect } from "@/components/activity-select";
import { useListPosition, cursorPosition } from "@/components/use-list-position";
import { AdminTDesignTable } from "@/components/admin-tdesign-table";

import { ArrowRightIcon, RefreshIcon } from "tdesign-icons-react";
import { Button, Tag } from "tdesign-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { api, ApiError, displayError } from "@/lib/api";
import { refundStatusLabel } from "@/lib/refund-display";
import { formatCentsAsYuan } from "@/lib/money";
import { formatShanghaiDateTime } from "@/lib/time";
import type { OrderListItem, OrderListPage } from "@/lib/types";

type OrderStatus = OrderListPage["status"];
const paymentThemes = {
  pending: "warning",
  unknown: "warning",
  paid_confirmed: "success",
  settled_zero: "success",
  closed_unpaid: "default",
} as const;

const statusTabs: Array<{ status: OrderStatus; label: string }> = [
  { status: "all", label: "全部订单" },
  { status: "pending", label: "待支付" },
  { status: "unknown", label: "支付确认中" },
  { status: "paid_confirmed", label: "已支付" },
  { status: "settled_zero", label: "优惠券结算" },
  { status: "closed_unpaid", label: "未付款关闭" },
];

export default function OrdersPage() {
  const [status, setStatus] = useState<OrderStatus>("all");
  const [cursorHistory, setCursorHistory] = useState<string[]>([""]);
  const [pageIndex, setPageIndex] = useState(0);
  const [refreshKey, setRefreshKey] = useState(0);
  const [page, setPage] = useState<OrderListPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const positionReady = useListPosition("orders", { status, cursorHistory, pageIndex }, (value) => {
    const position = cursorPosition(
      value,
      statusTabs.map((t) => t.status),
    );
    if (position) {
      setStatus(position.status as OrderStatus);
      setCursorHistory(position.cursorHistory);
      setPageIndex(position.pageIndex);
    }
  });
  useEffect(() => {
    if (!positionReady) return;
    const request = new AbortController();
    const query = new URLSearchParams({ status, limit: "50" });
    const cursor = cursorHistory[pageIndex];
    if (cursor) query.set("cursor", cursor);
    setPage(null);
    setLoading(true);
    setError("");
    void api<OrderListPage>(`/orders?${query}`, { signal: request.signal })
      .then((value) => {
        if (!request.signal.aborted) setPage(value);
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
          setNotice("订单记录已更新，已重新读取第一页，请重新核对。");
        } else setError(displayError(reason));
      })
      .finally(() => {
        if (!request.signal.aborted) setLoading(false);
      });
    return () => request.abort();
  }, [status, cursorHistory, pageIndex, refreshKey, positionReady]);

  function changeStatus(next: OrderStatus) {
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
            <h2>订单查询</h2>
            <p>核对订单支付事实、价格快照与退款进度；支付确认中不会显示为已付款。</p>
          </div>
          <span className="privacy-badge">活动运营权限</span>
        </div>
        <div className="filter-row">
          <div className="target-select">
            <span>支付状态</span>
            <ActivitySelect
              label="支付状态"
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
        <AdminTDesignTable<OrderListItem>
          rowKey="order_id"
          data={loading ? [] : page?.items ?? []}
          loadingText={loading ? "正在读取订单…" : undefined}
          empty={error ? "订单读取失败，请重试。" : "当前筛选没有订单。"}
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
            { colKey: "payment_status", title: "支付状态", cell: ({ row }) => (
                <Tag size="small" variant="light" theme={paymentThemes[row.payment_status] ?? "default"}>
                  {statusTabs.find((tab) => tab.status === row.payment_status)?.label || row.payment_status}
                </Tag>
              ) },
            { colKey: "payable_cents", title: "价格快照", cell: ({ row }) => (
                <>
                  <b>{formatCentsAsYuan(row.payable_cents)}</b>
                  <small>原价 {formatCentsAsYuan(row.original_price_cents)} · 抵扣 {formatCentsAsYuan(row.discount_cents)}</small>
                </>
              ) },
            { colKey: "actual_paid_cents", title: "实付金额", cell: ({ row }) =>
              row.actual_paid_cents === null ? "—" : formatCentsAsYuan(row.actual_paid_cents) },
            { colKey: "refund_status", title: "退款状态", cell: ({ row }) =>
              row.refund_case_id ? refundStatusLabel({ ...row, status: row.refund_status }) : "—" },
            { colKey: "created_at", title: "创建时间", cell: ({ row }) => formatShanghaiDateTime(row.created_at) },
            { colKey: "actions", title: "操作", cell: ({ row }) => (
                <Link className="table-link" href={`/orders/${row.order_id}`}>
                  订单详情 <ArrowRightIcon />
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
