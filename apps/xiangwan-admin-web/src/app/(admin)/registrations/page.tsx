"use client";

import { ActivitySelect } from "@/components/activity-select";
import { AnswerExport } from "@/components/answer-export";
import { AdminTDesignTable } from "@/components/admin-tdesign-table";
import { AdminFilters } from "@/components/admin-filters";

import { DownloadIcon, RefreshIcon, SearchIcon } from "tdesign-icons-react";
import { Button, Input, Tag } from "tdesign-react";
import Link from "next/link";
import { useListPosition } from "@/components/use-list-position";
import { RegistrationAnswerDrawer } from "@/components/registration-answer-drawer";
import type { AnswerTarget } from "@/lib/registration-answers";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, apiDownload, displayError } from "@/lib/api";
import {
  canOperateActivities,
  canReadAllRegistrations,
  canReadRegistrations,
} from "@/lib/admin-permissions";
import { listAllCheckinTargets } from "@/lib/checkin-targets";
import { formatShanghaiDateTime } from "@/lib/time";
import type { AuthStatus, CheckinTarget, Page, Registration } from "@/lib/types";

const participationLabels: Record<string, string> = {
  confirmed: "已确认",
  pending_payment: "待支付",
  cancelled: "已取消",
};
const participationThemes: Record<string, "success" | "warning" | "danger"> = {
  confirmed: "success",
  pending_payment: "warning",
  cancelled: "danger",
};
const participationOptions = [
  { value: "", label: "全部" },
  ...Object.entries(participationLabels).map(([value, label]) => ({ value, label })),
];

const paymentLabels: Record<string, string> = {
  pending: "待支付",
  unknown: "确认中",
  paid_confirmed: "已支付",
  not_required: "免费报名",
  settled_zero: "优惠券结算",
  closed_unpaid: "已关闭",
};

export default function RegistrationsPage() {
  const [result, setResult] = useState<Page<Registration> | null>(null);
  const [targets, setTargets] = useState<CheckinTarget[]>([]);
  const [seriesId, setSeriesId] = useState("");
  const [instanceId, setInstanceId] = useState("");
  const [sessionId, setSessionId] = useState("");
  const [rosterExporting, setRosterExporting] = useState(false);
  const [rosterError, setRosterError] = useState("");
  const rosterRequest = useRef<AbortController | null>(null);
  const [status, setStatus] = useState("");
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [ready, setReady] = useState(false);
  const [allSessionsAllowed, setAllSessionsAllowed] = useState(false);
  const [answerAccess, setAnswerAccess] = useState(false);
  const [answerTarget, setAnswerTarget] = useState<AnswerTarget | null>(null);
  const [pageNumber, setPageNumber] = useState(1);
  const pageSize = 50;
  const loadGeneration = useRef(0);
  const initializationGeneration = useRef(0);

  const positionReady = useListPosition(
    "registrations",
    { seriesId, instanceId, sessionId, status, pageNumber },
    (value) => {
      if (!value || typeof value !== "object") return;
      const v = value as Record<string, unknown>;
      if (
        typeof v.sessionId !== "string" ||
        (v.sessionId && !/^[a-f0-9-]{36}$/.test(v.sessionId)) ||
        typeof v.status !== "string" ||
        !["", "confirmed", "pending_payment", "cancelled"].includes(v.status) ||
        !Number.isSafeInteger(v.pageNumber) ||
        Number(v.pageNumber) < 1 ||
        Number(v.pageNumber) > 100000
      )
        return;
      for (const key of ["seriesId", "instanceId"])
        if (
          v[key] !== undefined &&
          (typeof v[key] !== "string" || (v[key] && !/^[a-f0-9-]{36}$/.test(String(v[key]))))
        )
          return;
      setSeriesId(String(v.seriesId || ""));
      setInstanceId(String(v.instanceId || ""));
      setSessionId(v.sessionId);
      setStatus(v.status);
      setPageNumber(Number(v.pageNumber));
    },
  );
  const initialize = useCallback(async () => {
    const generation = ++initializationGeneration.current;
    loadGeneration.current += 1;
    setReady(false);
    setResult(null);
    setAnswerTarget(null);
    setLoading(true);
    setError("");
    try {
      const [auth, availableTargets] = await Promise.all([
        api<AuthStatus>("/auth/status"),
        listAllCheckinTargets(),
      ]);
      if (generation !== initializationGeneration.current) return;
      if (!auth.enabled || !auth.authenticated || !canReadRegistrations(auth)) {
        throw new Error("当前账号没有报名管理权限。");
      }
      const canReadEverySession = canReadAllRegistrations(auth);
      const grantedSessions = new Set(auth.grants
        .filter((grant) => grant.capability === "onsite_checkin" && grant.scope_type === "session")
        .map((grant) => grant.scope_id));
      setTargets(canReadEverySession
        ? availableTargets
        : availableTargets.filter((target) => grantedSessions.has(target.session_id)));
      setAllSessionsAllowed(canReadEverySession);
      setAnswerAccess(canOperateActivities(auth));
      setReady(true);
    } catch (reason) {
      if (generation !== initializationGeneration.current) return;
      setAnswerAccess(false);
      setError(displayError(reason));
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void initialize();
    return () => {
      initializationGeneration.current += 1;
    };
  }, [initialize]);

  const seriesOptions = [
    ...new Map(
      targets.map((t) => [t.series_id, { value: t.series_id, label: t.series_title }]),
    ).values(),
  ];
  const instanceOptions = [
    ...new Map(
      targets
        .filter((t) => !seriesId || t.series_id === seriesId)
        .map((t) => [t.instance_id, { value: t.instance_id, label: t.instance_title }]),
    ).values(),
  ];
  const sessionOptions = targets
    .filter((t) => (!seriesId || t.series_id === seriesId) && (!instanceId || t.instance_id === instanceId))
    .map((t) => ({
      value: t.session_id,
      label: `${t.instance_title} · ${t.session_title} · ${formatShanghaiDateTime(t.session_start_at)}`,
    }));
  const emptySessionLabel = !ready
    ? (error ? "场次加载失败" : "正在读取授权场次")
    : allSessionsAllowed
      ? "全部授权场次"
      : targets.length === 0 ? "暂无授权场次" : "";
  useEffect(() => {
    rosterRequest.current?.abort();
    setRosterExporting(false);
    setRosterError("");
    return () => rosterRequest.current?.abort();
  }, [seriesId, instanceId, sessionId, status]);
  async function exportRoster() {
    if (rosterRequest.current && !rosterRequest.current.signal.aborted) return;
    const request = new AbortController();
    rosterRequest.current = request;
    setRosterExporting(true);
    setRosterError("");
    const query = new URLSearchParams();
    if (seriesId) query.set("series_id", seriesId);
    if (instanceId) query.set("instance_id", instanceId);
    if (sessionId) query.set("session_id", sessionId);
    if (status) query.set("participation_status", status);
    try {
      const blob = await apiDownload(`/registrations/export?${query}`, request.signal);
      if (request.signal.aborted) return;
      const url = URL.createObjectURL(blob),
        link = document.createElement("a");
      link.href = url;
      link.download = "享玩-筛选报名名单-脱敏.csv";
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 0);
    } catch (reason) {
      if (!request.signal.aborted) setRosterError(displayError(reason));
    } finally {
      if (rosterRequest.current === request) {
        rosterRequest.current = null;
        setRosterExporting(false);
      }
    }
  }

  const load = useCallback(async () => {
    if (!ready || !positionReady) return;
    const generation = ++loadGeneration.current;
    setResult(null);
    setAnswerTarget(null);
    setLoading(true);
    setError("");
    if (!allSessionsAllowed) {
      // A saved position can come from a different account in the same tab.
      const authorizedSeriesId = targets.some((target) => target.series_id === seriesId) ? seriesId : "";
      const seriesTargets = authorizedSeriesId
        ? targets.filter((target) => target.series_id === authorizedSeriesId)
        : targets;
      const authorizedInstanceId = seriesTargets.some((target) => target.instance_id === instanceId)
        ? instanceId
        : "";
      const allowedSessions = authorizedInstanceId
        ? seriesTargets.filter((target) => target.instance_id === authorizedInstanceId)
        : seriesTargets;
      const authorizedSessionId =
        allowedSessions.find((target) => target.session_id === sessionId)?.session_id ??
        allowedSessions[0]?.session_id ??
        "";
      if (
        authorizedSeriesId !== seriesId ||
        authorizedInstanceId !== instanceId ||
        authorizedSessionId !== sessionId ||
        (!authorizedSessionId && pageNumber > 1)
      ) {
        setSeriesId(authorizedSeriesId);
        setInstanceId(authorizedInstanceId);
        setSessionId(authorizedSessionId);
        setPageNumber(1);
        return;
      }
      if (!sessionId) {
        setResult({ items: [], total: 0, page: 1, page_size: pageSize });
        setLoading(false);
        return;
      }
    }
    const query = new URLSearchParams({ page: String(pageNumber), page_size: String(pageSize) });
    if (seriesId) query.set("series_id", seriesId);
    if (instanceId) query.set("instance_id", instanceId);
    if (sessionId) query.set("session_id", sessionId);
    if (status) query.set("participation_status", status);
    try {
      const page = await api<Page<Registration>>(`/registrations?${query}`);
      if (generation !== loadGeneration.current) return;
      const lastPage = Math.max(1, Math.ceil(page.total / pageSize));
      if (pageNumber > lastPage) {
        setPageNumber(lastPage);
        return;
      }
      setResult(page);
    } catch (reason) {
      if (generation !== loadGeneration.current) return;
      setError(displayError(reason));
    }
    setLoading(false);
  }, [
    allSessionsAllowed,
    pageNumber,
    ready,
    seriesId,
    instanceId,
    sessionId,
    status,
    positionReady,
    targets,
  ]);

  useEffect(() => {
    void load();
    return () => {
      loadGeneration.current += 1;
    };
  }, [load]);

  function changePage(nextPage: number) {
    if (ready && positionReady) {
      loadGeneration.current += 1;
      setLoading(true);
      setError("");
    }
    setPageNumber(nextPage);
  }

  const total = result?.total;
  const searchValue = search.trim().toLowerCase();
  const shown = (result?.items ?? []).filter((row) => {
    return (
      !searchValue ||
      row.contact_name.toLowerCase().includes(searchValue) ||
      row.contact_phone.toLowerCase().includes(searchValue) ||
      row.instance_title.toLowerCase().includes(searchValue)
    );
  });
  const hasScopeFilter = Boolean(seriesId || instanceId || sessionId || status);
  const filterDescription = `${search ? " · 本页搜索" : ""}${hasScopeFilter ? " · 已筛选" : ""}`;
  const summary = total === undefined ? "报名记录读取失败" : `共 ${total} 条 · 本页 ${shown.length} 条`;

  return (
    <div className="page-content">
      <section className="panel no-top-margin">
        <div className="panel-head">
          <div>
            <h2>报名记录</h2>
            <p>查看联系人、参与状态和签到进度。</p>
          </div>
          <span className="privacy-badge">敏感信息已保护</span>
        </div>
        {answerAccess && (
          <div className="filter-row">
            <Button
              tag="button"
              type="button"
              variant="outline"
              icon={<DownloadIcon aria-hidden="true" />}
              disabled={!ready || loading || rosterExporting}
              onClick={() => void exportRoster()}
            >
              {rosterExporting ? "正在导出完整筛选结果…" : "导出筛选报名名单（脱敏）"}
            </Button>
            <small>
              导出当前系列、期次、场次和参与状态的全部匹配记录，最多 10,000
              条；超过请缩小筛选。姓名、电话脱敏，不含答卷原文；本页搜索词不参与导出。
            </small>
            {rosterError && (
              <p className="inline-message error" role="alert">
                {rosterError}
              </p>
            )}
          </div>
        )}
        <AdminFilters summary={loading ? "正在读取报名记录" : summary + filterDescription}>
          <label>
            活动系列
            <ActivitySelect
              label="活动系列"
              value={seriesId}
              disabled={!ready}
              filterable
              options={[
                { value: "", label: "全部授权系列" },
                ...seriesOptions,
              ]}
              onChange={(value) => {
                setSeriesId(value);
                setInstanceId("");
                setSessionId(
                  allSessionsAllowed
                    ? ""
                    : targets.find((t) => !value || t.series_id === value)
                        ?.session_id || "",
                );
                changePage(1);
              }}
            />
          </label>
          <label>
            活动期次
            <ActivitySelect
              label="活动期次"
              value={instanceId}
              disabled={!ready}
              filterable
              options={[
                { value: "", label: "全部授权期次" },
                ...instanceOptions,
              ]}
              onChange={(value) => {
                setInstanceId(value);
                setSessionId(
                  allSessionsAllowed
                    ? ""
                    : targets.find(
                        (t) =>
                          (!seriesId || t.series_id === seriesId) &&
                          (!value || t.instance_id === value),
                      )?.session_id || "",
                );
                changePage(1);
              }}
            />
          </label>
          <label>
            场次
            <ActivitySelect
              label="场次"
              value={ready ? sessionId : ""}
              disabled={!ready || (!allSessionsAllowed && targets.length === 0)}
              filterable
              options={[
                ...(emptySessionLabel ? [{ value: "", label: emptySessionLabel }] : []),
                ...(ready ? sessionOptions : []),
              ]}
              onChange={(value) => {
                setSessionId(value);
                changePage(1);
              }}
            />
          </label>
          <label>
            参与状态
            <ActivitySelect
              label="参与状态"
              value={status}
              options={participationOptions}
              onChange={(value) => {
                setStatus(value);
                changePage(1);
              }}
            />
          </label>
          <label>
            搜索本页脱敏结果
            <Input
              className="activity-editor-input"
              prefixIcon={<SearchIcon aria-hidden="true" />}
              value={search}
              onChange={(value) => setSearch(String(value))}
              placeholder="姓名、脱敏手机号或活动名"
            />
          </label>
          <Button
            tag="button"
            type="button"
            variant="outline"
            icon={<RefreshIcon aria-hidden="true" />}
            disabled={loading}
            onClick={() => void initialize()}
          >
            刷新
          </Button>
        </AdminFilters>
        {answerAccess && (
          <AnswerExport
            seriesId={seriesId}
            instanceId={instanceId}
            sessionId={sessionId}
            status={status}
            disabled={!ready || loading}
          />
        )}
        {error && <div className="inline-message error table-message">{error}</div>}
        <AdminTDesignTable<Registration>
          rowKey="id"
          data={loading ? [] : shown}
          loadingText={loading ? "正在加载报名记录…" : undefined}
          empty={error ? "报名记录读取失败，请重试。" : "当前筛选下没有报名。"}
          columns={[
            { colKey: "contact_name", title: "报名用户", cell: ({ row }) => <b>{row.contact_name}</b> },
            { colKey: "contact_phone", title: "手机号" },
            { colKey: "instance_title", title: "活动 / 场次", cell: ({ row }) => (
                <>
                  <b>{row.instance_title}</b>
                  <small>{row.session_title}</small>
                  <small>
                    {row.session_start_at ? formatShanghaiDateTime(row.session_start_at) : "开始时间未设置"} —{" "}
                    {row.session_end_at ? formatShanghaiDateTime(row.session_end_at) : "结束时间未设置"}
                  </small>
                </>
              ) },
            { colKey: "created_at", title: "报名时间", cell: ({ row }) => formatShanghaiDateTime(row.created_at) },
            { colKey: "participation_status", title: "参与", cell: ({ row }) => (
                <Tag size="small" variant="light" theme={participationThemes[row.participation_status] ?? "default"}>
                  {participationLabels[row.participation_status] || "状态待确认"}
                </Tag>
              ) },
            { colKey: "payment_status", title: "支付", cell: ({ row }) => paymentLabels[row.payment_status || ""] || "—" },
            { colKey: "checkin_status", title: "签到", cell: ({ row }) => (
                <Tag size="small" variant="light"
                  theme={row.checkin_status === "checked_in" ? "success" : row.checkin_status === "revoked" ? "danger" : "warning"}>
                  {row.checkin_status === "checked_in" ? "已签到" : row.checkin_status === "revoked" ? "已撤销" : "待签到"}
                </Tag>
              ) },
            { colKey: "actions", title: "操作", cell: ({ row }) => (
                <div className="registration-row-actions">
                  <Link className="table-link" href={`/registrations/${encodeURIComponent(row.id)}`} prefetch={false}>
                    查看详情
                  </Link>
                  {answerAccess && (
                    <Button tag="button" type="button" variant="outline" size="small" onClick={() => setAnswerTarget({
                      registrationId: row.id,
                      instanceId: row.instance_id,
                      sessionId: row.session_id,
                      name: row.contact_name,
                      phone: row.contact_phone,
                      title: `${row.instance_title} · ${row.session_title}`,
                    })}>
                      查看问卷
                    </Button>
                  )}
                </div>
              ) },
          ]}
        />
        <div className="pagination-row">
          <span aria-live="polite">
            {loading || total === undefined
              ? `第 ${pageNumber} 页`
              : `共 ${total} 条 · 第 ${pageNumber} / ${Math.max(1, Math.ceil(total / pageSize))} 页`}
          </span>
          <div>
            <Button
              tag="button"
              type="button"
              variant="outline"
              disabled={loading || pageNumber <= 1}
              onClick={() => changePage(pageNumber - 1)}
            >
              上一页
            </Button>
            <Button
              tag="button"
              type="button"
              variant="outline"
              disabled={loading || total === undefined || pageNumber * pageSize >= total}
              onClick={() => changePage(pageNumber + 1)}
            >
              下一页
            </Button>
          </div>
        </div>
      </section>
      {answerTarget && answerAccess && (
        <RegistrationAnswerDrawer
          key={`${answerTarget.registrationId}:${answerTarget.instanceId}:${answerTarget.sessionId}`}
          target={answerTarget}
          onClose={() => setAnswerTarget(null)}
        />
      )}
    </div>
  );
}
