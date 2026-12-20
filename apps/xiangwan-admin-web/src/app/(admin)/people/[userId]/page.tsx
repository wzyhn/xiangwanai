"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import { ArrowLeftIcon, RefreshIcon } from "tdesign-icons-react";
import { Alert, Button, Loading, Tag } from "tdesign-react";
import { ActivitySelect } from "@/components/activity-select";
import { AdminTDesignTable } from "@/components/admin-tdesign-table";
import { UserAvatar } from "@/components/leader-preview";
import { RegistrationAnswerDrawer } from "@/components/registration-answer-drawer";
import { api, displayError, readAsOperator } from "@/lib/api";
import { leaderRoleLabel } from "@/lib/leaders";
import { usePresentationRoles } from "@/components/use-presentation-roles";
import { formatCentsAsYuan } from "@/lib/money";
import type { AnswerTarget } from "@/lib/registration-answers";
import { formatShanghaiDateTime } from "@/lib/time";
import type { ConsumerUserCouponPage, UserActivityPage } from "@/lib/types";

const statuses: Record<string, string> = {
  confirmed: "已报名",
  pending_payment: "待支付",
  cancelled: "已取消",
  active: "有效",
  revoked: "已撤销",
};
const couponStates: Record<string, string> = {
  available: "可使用",
  held: "占用中",
  correction_required: "待复核",
  expired: "已过期",
  redeemed: "已使用",
  invalidated: "已失效",
};

const allOption = { value: "", label: "全部" };
const activityKinds = [
  allOption,
  { value: "registration", label: "报名记录" },
  { value: "identity", label: "活动身份" },
];
const couponOptions = [
  { value: "all", label: "全部" },
  ...Object.entries(couponStates).map(([value, label]) => ({ value, label })),
];
const identityStatuses = ["active", "revoked"];

type CouponRead =
  | { status: "loading" | "hidden" }
  | { status: "loaded"; page: ConsumerUserCouponPage }
  | { status: "error"; message: string };

function UserCoupons({ userId }: { userId: string }) {
  const [state, setState] = useState("available");
  const [cursors, setCursors] = useState([""]);
  const [result, setResult] = useState<CouponRead>({ status: "loading" });
  const [revision, setRevision] = useState(0);
  const activeRequest = useRef<AbortController | null>(null);
  const cursor = cursors[cursors.length - 1];
  useEffect(() => {
    const request = new AbortController();
    activeRequest.current = request;
    setResult({ status: "loading" });
    const query = new URLSearchParams({ state, limit: "20" });
    if (cursor) query.set("cursor", cursor);
    void readAsOperator(request.signal, () => api<ConsumerUserCouponPage>(
      `/users/${userId}/coupons?${query}`, { signal: request.signal },
    ))
      .then((value) => {
        if (request.signal.aborted) return;
        if (value?.user_id !== userId || !Array.isArray(value.items) ||
          typeof value.next_cursor !== "string" || (cursor && value.next_cursor === cursor))
          throw new Error("优惠券与当前用户不匹配，请刷新后重试。");
        setResult({ status: "loaded", page: value });
      })
      .catch((reason) => {
        if (!request.signal.aborted) setResult({ status: "error", message: displayError(reason) });
      });
    const clear = () => {
      request.abort();
      setResult({ status: "hidden" });
    };
    const backgrounded = () => {
      if (document.visibilityState !== "visible") clear();
    };
    document.addEventListener("visibilitychange", backgrounded);
    window.addEventListener("pagehide", clear);
    return () => {
      request.abort();
      document.removeEventListener("visibilitychange", backgrounded);
      window.removeEventListener("pagehide", clear);
    };
  }, [userId, state, cursor, revision]);
  function invalidate() {
    activeRequest.current?.abort();
    setResult({ status: "loading" });
  }
  function retry() {
    invalidate();
    setRevision((value) => value + 1);
  }
  function refresh() {
    setCursors([""]);
    retry();
  }
  const page = result.status === "loaded" ? result.page : null;
  const nextCursor = page?.next_cursor;
  const loading = result.status === "loading";
  return (
    <section className="panel no-top-margin">
      <div className="panel-head">
        <div>
          <h3>当前优惠券</h3>
          <p>按实际券状态查看，报名不会自动发券。</p>
        </div>
      </div>
      <div className="filter-row">
        <label>
          券状态
          <ActivitySelect
            label="券状态"
            value={state}
            options={couponOptions}
            onChange={(next) => {
              invalidate();
              setState(next);
              setCursors([""]);
            }}
          />
        </label>
        <Button tag="button" type="button" variant="outline" icon={<RefreshIcon aria-hidden="true" />}
          disabled={loading} onClick={refresh}>
          刷新优惠券
        </Button>
        {(result.status === "error" || result.status === "hidden") && (
          <Button tag="button" type="button" variant="outline" onClick={retry}>
            {result.status === "error" ? "重试读取优惠券" : "重新读取优惠券"}
          </Button>
        )}
      </div>
      {result.status === "error" ? (
        <div className="table-message" role="alert"><Alert theme="error" message={result.message} /></div>
      ) : (
        <AdminTDesignTable<ConsumerUserCouponPage["items"][number]>
          rowKey="id"
          data={page?.items ?? []}
          empty={loading ? <div role="status"><Loading text="正在读取优惠券…" /></div>
            : result.status === "hidden" ? "优惠券已收起，可重新读取。" : "当前分类没有优惠券"}
          columns={[
            { colKey: "face_value_cents", title: "面额", cell: ({ row }) => <b>{formatCentsAsYuan(row.face_value_cents)}</b> },
            { colKey: "minimum_order_cents", title: "使用门槛", cell: ({ row }) => `满 ${formatCentsAsYuan(row.minimum_order_cents)} 可用` },
            { colKey: "scope_label", title: "适用范围" },
            { colKey: "expires_at", title: "有效期", cell: ({ row }) => (
                <>
                  {formatShanghaiDateTime(row.valid_from)}
                  <small>至 {formatShanghaiDateTime(row.expires_at)}</small>
                </>
              ) },
            { colKey: "state", title: "状态", cell: ({ row }) => (
                <Tag size="small" variant="light">{couponStates[row.state] || "状态待核对"}</Tag>
              ) },
          ]}
        />
      )}
      <div className="pagination-row">
        <span aria-live="polite">
          第 {cursors.length} 页{page ? ` · ${page.items.length} 张券` : ""}
        </span>
        <div>
          <Button
            tag="button"
            type="button"
            variant="outline"
            disabled={loading || cursors.length <= 1}
            onClick={() => {
              invalidate();
              setCursors(cursors.slice(0, -1));
            }}
          >
            上一页
          </Button>
          <Button
            tag="button"
            type="button"
            variant="outline"
            disabled={loading || !nextCursor}
            onClick={() => {
              if (!nextCursor) return;
              invalidate();
              setCursors([...cursors, nextCursor]);
            }}
          >
            下一页
          </Button>
        </div>
      </div>
    </section>
  );
}

export default function ConsumerUserPage() {
  const presentationRoles = usePresentationRoles();
  const { userId } = useParams<{ userId: string }>();
  const validId =
    /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(userId) &&
    userId !== "00000000-0000-0000-0000-000000000000";
  const [tab, setTab] = useState<"activities" | "answers" | "coupons">("activities");
  const [kind, setKind] = useState("");
  const [status, setStatus] = useState("");
  const [role, setRole] = useState("");
  const [pageNumber, setPageNumber] = useState(1);
  const [activities, setActivities] = useState<UserActivityPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const [target, setTarget] = useState<AnswerTarget | null>(null);
  const activeRequest = useRef<AbortController | null>(null);
  const filterKind = tab === "answers" ? "registration" : kind;
  const clear = useCallback(() => {
    activeRequest.current?.abort();
    setActivities(null);
    setTarget(null);
    setLoading(false);
  }, []);
  useEffect(() => {
    clear();
    if (!validId) {
      setError("用户地址有误，请返回用户管理重新选择。");
      return;
    }
    const request = new AbortController();
    activeRequest.current = request;
    setLoading(true);
    setError("");
    const query = new URLSearchParams({ page: String(pageNumber), page_size: "20" });
    if (filterKind) query.set("kind", filterKind);
    if (status) query.set("status", status);
    if (role) query.set("role", role);
    void readAsOperator(request.signal, () => api<UserActivityPage>(
      `/users/${userId}/activities?${query}`, { signal: request.signal },
    ))
      .then((value) => {
        if (request.signal.aborted) return;
        if (value?.user?.id !== userId || value.page !== pageNumber || !Array.isArray(value.items))
          throw new Error("活动记录与当前用户不匹配，请刷新后重试。");
        setActivities(value);
      })
      .catch((reason) => {
        if (!request.signal.aborted) setError(displayError(reason));
      })
      .finally(() => {
        if (!request.signal.aborted) setLoading(false);
      });
    const backgrounded = () => {
      if (document.visibilityState !== "visible") clear();
    };
    document.addEventListener("visibilitychange", backgrounded);
    return () => {
      request.abort();
      document.removeEventListener("visibilitychange", backgrounded);
    };
  }, [userId, validId, filterKind, status, role, pageNumber, revision, clear]);

  const user = activities?.user;
  const summary = activities?.summary;
  const statusOptions = [
    allOption,
    ...Object.entries(statuses)
      .filter(([code]) => !filterKind || identityStatuses.includes(code) === (filterKind === "identity"))
      .map(([value, label]) => ({ value, label })),
  ];
  const roleOptions = [
    allOption,
    ...presentationRoles.items.map((item) => ({
      value: item.code,
      label: item.active ? item.name : `${item.name}（已停用）`,
    })),
  ];
  function selectTab(next: typeof tab) {
    setTab(next);
    setKind("");
    setStatus("");
    setRole("");
    setPageNumber(1);
    setTarget(null);
  }
  return (
    <div className="page-content consumer-user-page">
      <Link className="back-link" href="/people">
        <ArrowLeftIcon />
        返回用户管理
      </Link>
      <section className="panel">
        <div className="panel-head">
          <div className="user-name-cell">
            {user && <UserAvatar nickname={user.nickname} url={user.avatar_url} />}
            <div>
              <h2>{user?.nickname || "用户详情"}</h2>
              <p>
                {user
                  ? user.phone_masked || "未填写手机号"
                  : loading
                    ? "正在读取用户信息…"
                    : "请刷新后查看"}
              </p>
            </div>
          </div>
          <Button
            tag="button"
            type="button"
            variant="outline"
            icon={<RefreshIcon aria-hidden="true" />}
            onClick={() => setRevision((v) => v + 1)}
          >
            刷新
          </Button>
        </div>
        {user && (
          <div className="user-profile-copy">
            <p>{user.occupation || "未填写职业"}</p>
            <div className="leader-tags">
              {user.tags.map((tag) => (
                  <Tag key={tag} variant="light">{tag}</Tag>
              ))}
            </div>
            <p>{user.introduction || "未填写个人简介"}</p>
          </div>
        )}
        <div className="user-summary-grid">
          <div>
            <strong>{summary?.confirmed_registrations ?? "—"}</strong>
            <span>有效报名场次</span>
          </div>
          <div>
            <strong>{summary?.attended_sessions ?? "—"}</strong>
            <span>有效签到场次</span>
          </div>
        </div>
        <div className="user-identity-overview">
          <h3>本场身份总览</h3>
          <div className="leader-tags">
            {summary?.current_roles.length ? (
              summary.current_roles.map((item) => (
                <Tag key={item.role} variant="light">
                  {leaderRoleLabel(
                    item.role,
                    presentationRoles.items.find((role) => role.code === item.role)?.name,
                  )}{" "}
                  · {item.count} 期
                </Tag>
              ))
            ) : (
              <span>{summary ? "暂无有效本场身份" : "正在核对身份"}</span>
            )}
          </div>
          <p className="field-help">
            统计全部记录中的有效本场身份，权益角色在公开人物与权益角色中管理。
          </p>
        </div>
      </section>
      {error && (
        <div role="alert"><Alert theme="error" message={error} /></div>
      )}
      <nav className="activity-workflow-tabs" aria-label="用户行为视图">
        {([
          ["activities", "活动记录"],
          ["answers", "报名问卷"],
          ["coupons", "当前优惠券"],
        ] as const).map(([value, label]) => (
          <Button key={value} tag="button" type="button"
            variant={tab === value ? "base" : "outline"}
            theme={tab === value ? "primary" : "default"}
            aria-current={tab === value ? "page" : undefined}
            onClick={() => selectTab(value)}
          >
            {label}
          </Button>
        ))}
        <Link className="secondary-button" href={`/works?author_id=${encodeURIComponent(userId)}`}>
          查看作品
        </Link>
      </nav>
      {presentationRoles.error && (
        <div className="inline-message">
          <div role="alert"><Alert theme="error" message="身份目录读取失败，历史记录仍保留。" /></div>
          <Button tag="button" type="button" variant="outline" onClick={() => void presentationRoles.reload()}>
            重新读取身份目录
          </Button>
        </div>
      )}
      {tab === "coupons" ? (
        validId && <UserCoupons key={userId} userId={userId} />
      ) : (
        <section className="panel no-top-margin">
          <div className="filter-row">
            {tab === "activities" && (
              <label>
                记录类型
                <ActivitySelect
                  label="记录类型"
                  value={kind}
                  options={activityKinds}
                  onChange={(next) => {
                    setKind(next);
                    setStatus("");
                    setRole("");
                    setPageNumber(1);
                  }}
                />
              </label>
            )}
            <label>
              状态
              <ActivitySelect
                label="状态"
                value={status}
                options={statusOptions}
                onChange={(next) => {
                  setStatus(next);
                  setPageNumber(1);
                }}
              />
            </label>
            {filterKind !== "registration" && (
              <label>
                本场身份
                <ActivitySelect
                  label="本场身份"
                  value={role}
                  options={roleOptions}
                  onChange={(next) => {
                    setRole(next);
                    if (next) {
                      setKind("identity");
                      if (!identityStatuses.includes(status)) setStatus("");
                    }
                    setPageNumber(1);
                  }}
                />
              </label>
            )}
            <Button
              tag="button"
              type="button"
              variant="outline"
              onClick={() => {
                setKind("");
                setStatus("");
                setRole("");
                setPageNumber(1);
              }}
            >
              重置筛选
            </Button>
          </div>
          <AdminTDesignTable<UserActivityPage["items"][number]>
            rowKey="id"
            data={activities?.items ?? []}
            empty={loading ? <div role="status"><Loading text="正在读取活动记录…" /></div>
              : activities ? "当前筛选没有活动记录" : "刷新后查看活动记录"}
            columns={[
              { colKey: "title", title: "活动 / 场次", cell: ({ row }) => (
                  <Link className="table-link" href={`/activities/${row.instance_id}`}>{row.title}</Link>
                ) },
              { colKey: "kind", title: "记录类型", cell: ({ row }) => row.kind === "registration" ? "报名记录" : "活动身份" },
              { colKey: "role", title: "本场身份", cell: ({ row }) => row.role ? leaderRoleLabel(row.role, row.role_name) : "—" },
              { colKey: "status", title: "状态", cell: ({ row }) => (
                  <Tag size="small" variant="light">{statuses[row.status] || "状态待核对"}</Tag>
                ) },
              { colKey: "occurred_at", title: "时间", cell: ({ row }) => formatShanghaiDateTime(row.occurred_at) },
              { colKey: "answer", title: "问卷内容", cell: ({ row }) => {
                  const sessionId = row.session_id;
                  return row.kind === "registration" && sessionId && user ? (
                    <Button tag="button" type="button" theme="primary" variant="text" onClick={() =>
                      setTarget({
                        registrationId: row.id,
                        instanceId: row.instance_id,
                        sessionId,
                        name: user.nickname,
                        phone: user.phone_masked,
                        title: row.title,
                      })}>
                      查看问卷
                    </Button>
                  ) : "—";
                } },
            ]}
          />
          <div className="pagination-row">
            <span>
              共 {activities?.total ?? "—"} 条记录 · 第 {pageNumber} 页
            </span>
            <div>
              <Button
                tag="button"
                type="button"
                variant="outline"
                disabled={loading || pageNumber <= 1}
                onClick={() => setPageNumber((v) => v - 1)}
              >
                上一页
              </Button>
              <Button
                tag="button"
                type="button"
                variant="outline"
                disabled={
                  loading || !activities || pageNumber * activities.page_size >= activities.total
                }
                onClick={() => setPageNumber((v) => v + 1)}
              >
                下一页
              </Button>
            </div>
          </div>
        </section>
      )}
      {target && (
        <RegistrationAnswerDrawer
          key={`${target.registrationId}:${target.instanceId}:${target.sessionId}`}
          target={target}
          onClose={() => setTarget(null)}
        />
      )}
    </div>
  );
}
