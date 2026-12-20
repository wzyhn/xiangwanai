"use client";

import {
  ArrowLeftIcon,
  CalendarEventIcon,
  MoneyIcon,
  AssignmentCheckedIcon,
  SecuredIcon,
} from "tdesign-icons-react";
import { Alert, Button, Loading } from "tdesign-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, displayError, readAsOperator } from "@/lib/api";
import type { AnswerTarget } from "@/lib/registration-answers";
import { canOperateActivities, canReadAuditLog } from "@/lib/admin-permissions";
import { ActivitySelect } from "@/components/activity-select";
import { CheckinRevocation } from "@/components/checkin-revocation";
import { RegistrationAnswerDrawer } from "@/components/registration-answer-drawer";
import { formatShanghaiDateTime } from "@/lib/time";
import type { AuthStatus, RegistrationDetail } from "@/lib/types";

const statusLabel: Record<string, string> = {
  pending_payment: "待支付",
  confirmed: "已确认",
  cancelled: "已取消",
  pending: "待支付",
  unknown: "确认中",
  paid_confirmed: "已支付",
  not_required: "免费报名",
  settled_zero: "优惠券结算",
  none: "无退款",
  closed_unpaid: "已关闭",
  pending_manual: "待处理",
  processing: "退款中",
  failed: "处理失败",
  rejected: "不予退款",
  refunded: "已退款",
  checked_in: "已签到",
  revoked: "已撤销",
  not_checked_in: "待签到",
};

function label(value?: string): string {
  return value ? statusLabel[value] || "状态待确认" : "—";
}

const contactPurposes = [
  { value: "activity_coordination", label: "活动联络" },
  { value: "onsite_verification", label: "现场核对" },
];

type MaskedRegistration = { detail: RegistrationDetail; auth: AuthStatus };
type ContactState =
  | { status: "idle" | "loading" }
  | { status: "loaded"; value: NonNullable<RegistrationDetail["contact"]> }
  | { status: "error"; message: string };

function readMaskedRegistration(registrationId: string, signal: AbortSignal) {
  return readAsOperator(signal, async ({ owner }): Promise<MaskedRegistration> => {
    const [detail, auth] = await Promise.all([
      api<RegistrationDetail>(`/registrations/${encodeURIComponent(registrationId)}`, { signal }),
      api<AuthStatus>("/auth/status", { signal }),
    ]);
    if (!auth.authenticated || auth.principal_id !== owner)
      throw new Error("登录状态已改变，请重新读取。");
    if (detail?.id !== registrationId || detail.contact)
      throw new Error("报名详情与当前记录不匹配，请重新读取。");
    return { detail, auth };
  });
}

export default function RegistrationDetailPage() {
  const { registrationId } = useParams<{ registrationId: string }>();
  return <RegistrationDetailView key={registrationId} registrationId={registrationId} />;
}

function RegistrationDetailView({ registrationId }: { registrationId: string }) {
  const [registration, setRegistration] = useState<MaskedRegistration | null>(null);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const detailRequest = useRef<AbortController | null>(null);
  const [checkinNotice, setCheckinNotice] = useState("");
  const [contact, setContact] = useState<ContactState>({ status: "idle" });
  const [contactPurpose, setContactPurpose] = useState("activity_coordination");
  const contactRequest = useRef<AbortController | null>(null);
  const contactTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const contactLink = useRef<HTMLAnchorElement | null>(null);
  const contactAction = useRef<HTMLElement | null>(null);
  const [answerTarget, setAnswerTarget] = useState<AnswerTarget | null>(null);
  const [technicalDetails, setTechnicalDetails] = useState(false);

  const cancelContactRead = useCallback(() => {
    contactRequest.current?.abort();
    contactRequest.current = null;
    if (contactTimer.current) clearTimeout(contactTimer.current);
    contactTimer.current = null;
  }, []);

  const hideContact = useCallback((restoreFocus = false) => {
    cancelContactRead();
    if (restoreFocus && contactLink.current && document.activeElement === contactLink.current)
      contactAction.current?.focus({ preventScroll: true });
    setContact({ status: "idle" });
  }, [cancelContactRead]);

  async function revealContact(detail: RegistrationDetail) {
    if (contactRequest.current || document.visibilityState !== "visible") return;
    const request = new AbortController();
    contactRequest.current = request;
    setContact({ status: "loading" });
    try {
      const query = new URLSearchParams({ contact_purpose: contactPurpose });
      const value = await readAsOperator(request.signal, () => api<RegistrationDetail>(
        `/registrations/${encodeURIComponent(detail.id)}?${query}`, { signal: request.signal },
      ));
      if (contactRequest.current !== request) return;
      if (document.visibilityState !== "visible") {
        hideContact();
        return;
      }
      if (value?.id !== detail.id || value.instance_id !== detail.instance_id ||
        value.session_id !== detail.session_id || !value.contact)
        throw new Error("联系人与当前报名记录不匹配，请重新读取。");
      setContact({ status: "loaded", value: value.contact });
      contactTimer.current = setTimeout(() => hideContact(true), 60_000);
    } catch (reason) {
      if (contactRequest.current === request)
        setContact({ status: "error", message: displayError(reason) });
    } finally {
      if (contactRequest.current === request) contactRequest.current = null;
    }
  }

  useEffect(() => {
    const request = new AbortController();
    detailRequest.current = request;
    setError("");
    void readMaskedRegistration(registrationId, request.signal)
      .then((value) => {
        if (!request.signal.aborted) setRegistration(value);
      })
      .catch((reason: unknown) => {
        if (!request.signal.aborted) setError(displayError(reason));
      });
    return () => request.abort();
  }, [registrationId, revision]);

  useEffect(() => {
    const leave = () => hideContact();
    const hideWhenBackgrounded = () => {
      if (document.visibilityState !== "visible") leave();
    };
    document.addEventListener("visibilitychange", hideWhenBackgrounded);
    window.addEventListener("blur", leave);
    window.addEventListener("pagehide", leave);
    return () => {
      cancelContactRead();
      document.removeEventListener("visibilitychange", hideWhenBackgrounded);
      window.removeEventListener("blur", leave);
      window.removeEventListener("pagehide", leave);
    };
  }, [cancelContactRead, hideContact]);

  if (!registration)
    return (
      <div className="page-content registration-detail">
        <Link className="back-link" href="/registrations">
          <ArrowLeftIcon /> 返回报名管理
        </Link>
        {error ? (
          <section className="panel registration-private-panel">
            <div role="alert"><Alert theme="error" message={error} /></div>
            <Button tag="button" type="button" variant="outline"
              onClick={() => { setError(""); setRevision((current) => current + 1); }}>
              重新读取报名详情
            </Button>
          </section>
        ) : (
          <div className="inline-message" role="status"><Loading text="正在读取报名详情…" /></div>
        )}
      </div>
    );

  const { detail, auth } = registration;
  const canRevealPrivate = canOperateActivities(auth);

  return (
    <div className="page-content detail-page registration-detail">
      <Link className="back-link" href="/registrations">
        <ArrowLeftIcon /> 返回报名管理
      </Link>
      <section className="detail-hero">
        <div>
          <span className="eyebrow">报名记录</span>
          <h2>
            {detail.contact_name} · {detail.contact_phone}
          </h2>
          <p>
            {detail.instance_title} / {detail.session_title}
          </p>
        </div>
        <span className={`status-pill ${detail.participation_status}`}>
          {label(detail.participation_status)}
        </span>
      </section>
      <section className="panel">
        <h3>实际场次时间</h3>
        <p>
          开始：
          {detail.session_start_at ? formatShanghaiDateTime(detail.session_start_at) : "未提供"}
        </p>
        <p>
          结束：{detail.session_end_at ? formatShanghaiDateTime(detail.session_end_at) : "未提供"}
        </p>
      </section>
      <div className="fact-grid">
        <article>
          <CalendarEventIcon />
          <span>参与状态</span>
          <b>{label(detail.participation_status)}</b>
          <small>
            {detail.confirmed_at
              ? `确认于 ${formatShanghaiDateTime(detail.confirmed_at)}`
              : "尚未确认"}
          </small>
        </article>
        {detail.payment_status !== undefined && (
          <article>
            <MoneyIcon />
            <span>支付 / 退款</span>
            <b>{label(detail.payment_status)}</b>
            <small>
              {label(detail.refund_status)}
              {detail.refund_status &&
                detail.refund_status !== "none" &&
                ` · 已退 ¥${((detail.successful_refund_cents || 0) / 100).toFixed(2)}`}
            </small>
          </article>
        )}
        <article>
          <AssignmentCheckedIcon />
          <span>签到状态</span>
          <b>{label(detail.checkin_status)}</b>
          <small>
            {detail.checked_in_at ? formatShanghaiDateTime(detail.checked_in_at) : "尚未签到"}
          </small>
        </article>
        <article>
          <SecuredIcon />
          <span>报名信息</span>
          <b>已完整记录</b>
          <small>隐私说明 {detail.privacy_policy_version || "未记录"}</small>
        </article>
      </div>
      {checkinNotice && (
        <p role="status" className="inline-message success">
          {checkinNotice}
        </p>
      )}
      {canReadAuditLog(auth) && detail.checkin_id && (
        <CheckinRevocation
          detail={detail}
          onComplete={async (notice) => {
            hideContact();
            setAnswerTarget(null);
            const signal = detailRequest.current?.signal;
            if (!signal) throw new Error("报名记录已变化，请重新读取。");
            const value = await readMaskedRegistration(registrationId, signal);
            setRegistration(value);
            setCheckinNotice(notice);
          }}
        />
      )}
      <section className="panel registration-private-panel" aria-labelledby="registration-contact-title">
        <h3 id="registration-contact-title">报名联系人</h3>
        {canRevealPrivate ? (
          <div className="registration-private-controls">
            <label>
              查看用途
              <ActivitySelect
                label="查看用途"
                value={contactPurpose}
                options={contactPurposes}
                onChange={(next) => {
                  hideContact();
                  setContactPurpose(next);
                }}
                required
              />
            </label>
            <Button
              ref={contactAction}
              tag="button"
              type="button"
              variant="outline"
              onClick={() => {
                if (contact.status === "loaded" || contact.status === "loading") hideContact(true);
                else void revealContact(detail);
              }}
            >
              {contact.status === "loaded" ? "收起联系人" :
                contact.status === "loading" ? "取消读取" : "查看姓名与电话"}
            </Button>
          </div>
        ) : (
          <p className="field-help">
            当前账号只能查看脱敏报名信息。查看姓名和电话需要活动运营权限。
          </p>
        )}
        {canRevealPrivate && contact.status === "loaded" && (
          <div>
            <p>姓名 / 昵称：{contact.value.name || "未填写"}</p>
            <p>
              联系电话：
              {contact.value.phone ? (
                <a ref={contactLink} href={`tel:${contact.value.phone}`}>{contact.value.phone}</a>
              ) : "未填写"}
            </p>
            <p className="field-help">1 分钟后或切出页面时自动收起。</p>
          </div>
        )}
        {contact.status === "loading" && (
          <div role="status"><Loading text="正在读取联系人…" /></div>
        )}
        {contact.status === "error" && (
          <div role="alert"><Alert theme="error" message={contact.message} /></div>
        )}
      </section>
      <section className="panel registration-private-panel">
        <h3>报名问卷答卷</h3>
        {canRevealPrivate ? (
          <Button tag="button" type="button" variant="outline" onClick={() => {
            hideContact();
            setAnswerTarget({
              registrationId: detail.id,
              instanceId: detail.instance_id,
              sessionId: detail.session_id,
              name: detail.contact_name,
              phone: detail.contact_phone,
              title: detail.instance_title,
            });
          }}>
            查看本笔答卷
          </Button>
        ) : (
          <p className="field-help">查看原始答卷需要活动运营权限。</p>
        )}
      </section>
      <section className="panel technical-details registration-private-panel">
        <Button tag="button" type="button" variant="text" aria-expanded={technicalDetails}
          aria-controls="registration-record-identifiers" onClick={() => setTechnicalDetails(!technicalDetails)}>
          查看记录编号
        </Button>
        <dl id="registration-record-identifiers" className="identity-list" hidden={!technicalDetails}>
          <div>
            <dt>报名记录</dt>
            <dd>{detail.id}</dd>
          </div>
          <div>
            <dt>活动系列</dt>
            <dd>{detail.series_id}</dd>
          </div>
          <div>
            <dt>活动期次</dt>
            <dd>{detail.instance_id}</dd>
          </div>
          <div>
            <dt>活动场次</dt>
            <dd>{detail.session_id}</dd>
          </div>
          {detail.checkin_id && (
            <div>
              <dt>签到记录</dt>
              <dd>{detail.checkin_id}</dd>
            </div>
          )}
        </dl>
      </section>
      {answerTarget && (
        <RegistrationAnswerDrawer target={answerTarget} onClose={() => setAnswerTarget(null)} />
      )}
    </div>
  );
}
