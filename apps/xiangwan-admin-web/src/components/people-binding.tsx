"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Button } from "tdesign-react";
import { ActivityEditorInput } from "@/components/activity-editor-input";
import { OwnedRecoveryStatus } from "@/components/owned-recovery-status";
import { PeopleReasonDialog } from "@/components/people-reason-dialog";
import { api, displayError, operationKey, ownedDefinitiveFailure } from "@/lib/api";
import {
  parsePeopleBindingRecovery,
  peopleBindingRecoveryKey,
  type PeopleBindingRecovery,
} from "@/lib/people-binding-recovery";
import type { Person } from "@/lib/types";
import { useEditorLeaveGuard } from "./use-editor-leave-guard";
import { useOwnedRecovery } from "./use-owned-recovery";

type Binding = {
  id: string;
  people_profile_id: string;
  status: "active" | "revoked";
  version: number;
};
type Invitation = {
  id: string;
  people_profile_id: string;
  profile_version: number;
  status: "pending" | "accepted" | "revoked";
  version: number;
  expires_at: string;
  code?: string;
};
type InvitationMetadata = Omit<Invitation, "code">;
type PrivateInvitation = { code: string; expiresAt: number; csrf: string };
type OperationPrompt = {
  kind: PeopleBindingRecovery["kind"];
  original?: PeopleBindingRecovery;
  invitation?: InvitationMetadata;
};

const inviteRevokeNotice = "未使用邀请已撤销，原邀请码立即失效。";
const bindingRevokeNotice = "账号绑定已撤销，历史事实已保留。";
const expiryNotice = "邀请码已过期并收起，仍可撤销未使用邀请。";
const copyManually = "无法自动复制，请手动选择邀请码复制。";
const codePattern = /^[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}$/;
const maxTimerDelay = 2_147_483_647;

export function PeopleBindingControls({
  person,
  onComplete,
}: {
  person: Person;
  onComplete: (notice?: string) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [invitation, setInvitation] = useState<InvitationMetadata | null>(null);
  const [privateCode, setPrivateCode] = useState<PrivateInvitation | null>(null);
  const [copyMessage, setCopyMessage] = useState("");
  const [prompt, setPrompt] = useState<OperationPrompt | null>(null);
  const [pending, setPending] = useState<PeopleBindingRecovery | null>(null);
  const working = useRef(false);
  const active = useRef(false);
  const exposureVersion = useRef(0);
  const recovery = useOwnedRecovery(peopleBindingRecoveryKey(person.id));
  useEditorLeaveGuard({ dirty: false, pending: Boolean(pending), busy: busy || Boolean(prompt) });

  const hideCode = useCallback(() => {
    exposureVersion.current += 1;
    setPrivateCode(null);
    setCopyMessage("");
  }, []);

  useEffect(() => {
    active.current = true;
    const exposure = exposureVersion;
    const onVisibility = () => {
      if (document.visibilityState !== "visible") hideCode();
    };
    const onPageHide = () => flushSync(hideCode);
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) hideCode();
    };
    window.addEventListener("blur", hideCode);
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("pageshow", onPageShow);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      active.current = false;
      exposure.current += 1;
      window.removeEventListener("blur", hideCode);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("pageshow", onPageShow);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [hideCode]);

  useEffect(() => {
    if (!privateCode) return;
    let timer: ReturnType<typeof setTimeout>;
    const expire = () => {
      const remaining = privateCode.expiresAt - Date.now();
      if (remaining > 0) {
        timer = setTimeout(expire, Math.min(remaining, maxTimerDelay));
      } else {
        hideCode();
        setMessage(expiryNotice);
      }
    };
    expire();
    return () => clearTimeout(timer);
  }, [hideCode, privateCode]);

  useEffect(() => {
    if (!recovery.ready) return;
    try {
      setPending(
        recovery.raw ? parsePeopleBindingRecovery(JSON.parse(recovery.raw), person.id) : null,
      );
    } catch {
      recovery.block();
    }
  }, [recovery, person.id]);

  function openOperation(cancelInvitation = false) {
    if (working.current || !recovery.ready) return;
    if (cancelInvitation) {
      if (pending || invitation?.status !== "pending") return;
      setPrompt({ kind: "invitation_revoke", invitation });
    } else if (pending) {
      setPrompt({ kind: pending.kind, original: pending });
    } else {
      setPrompt({ kind: person.has_active_binding ? "revoke" : "invite" });
    }
  }

  async function operate(confirmed: OperationPrompt, reason: string) {
    if (working.current || !recovery.ready) return;
    working.current = true;
    setPrompt(null);
    setBusy(true);
    setMessage("");
    hideCode();
    const exposure = exposureVersion.current;
    let command = confirmed.original;
    let retained = false;
    let csrf: string | null = null;

    try {
      let bindingReadCsrf: string | undefined;
      if (!command) {
        const { kind } = confirmed;
        let expectedVersion = person.version;
        let bindingId: string | undefined;
        if (kind === "invitation_revoke") {
          const target = confirmed.invitation;
          if (!target || target.id !== invitation?.id || invitation.status !== "pending")
            throw new Error("邀请状态已变化，请刷新核对");
          expectedVersion = target.version;
          bindingId = target.id;
        } else if (kind === "revoke") {
          bindingReadCsrf = (await recovery.check()).csrf;
          const binding = await api<Binding>(`/people/${person.id}/binding`);
          if (
            binding.people_profile_id !== person.id ||
            binding.status !== "active" ||
            !Number.isSafeInteger(binding.version) ||
            binding.version < 1 ||
            !binding.id
          )
            throw new Error("绑定状态已变化，请刷新核对");
          expectedVersion = binding.version;
          bindingId = binding.id;
        }
        command = {
          version: 1, kind, profileId: person.id, expectedVersion, operation: operationKey(),
          reason, ...(bindingId ? { bindingId } : {}),
        };
      }

      const headers = await recovery.headers(command.operation);
      csrf = headers.get("X-Xiangwan-CSRF-Token");
      if (bindingReadCsrf && bindingReadCsrf !== csrf)
        throw new Error("登录状态已改变，请重新登录核对。");
      if (!active.current) return;
      const checkpoint = JSON.stringify(command);
      recovery.write(checkpoint);
      retained = true;
      setPending(command);
      const route = command.kind === "invite" ? "binding-invitations"
        : command.kind === "invitation_revoke" ? "binding-invitation-revocations"
        : "binding-revocations";
      const result = await api<Invitation | Binding>(`/people/${person.id}/${route}`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          expected_version: command.expectedVersion,
          reason: command.reason,
          ...(command.bindingId ? { binding_id: command.bindingId } : {}),
        }),
      });
      if (!active.current) return;
      if ((await recovery.check()).csrf !== csrf)
        throw new Error("登录状态已改变，请用原账号核对操作。");
      if (result.people_profile_id !== person.id)
        throw new Error("绑定回执身份不一致，请用原请求核对");

      let acceptedInvitation: InvitationMetadata | null = null;
      let disclosure: PrivateInvitation | null = null;
      let notice: string;
      if (command.kind === "invite") {
        const { code, ...metadata } = result as Invitation;
        const expiry = Date.parse(metadata.expires_at);
        if (
          metadata.id !== command.operation ||
          metadata.profile_version !== command.expectedVersion ||
          !["pending", "accepted", "revoked"].includes(metadata.status) ||
          metadata.version !== (metadata.status === "pending" ? 1 : 2) ||
          !Number.isFinite(expiry) ||
          (code !== undefined && (!codePattern.test(code) || !code.startsWith(`${metadata.id}.`)))
        )
          throw new Error("邀请回执无法确认，请用原请求核对");
        acceptedInvitation = metadata;
        const unexpired = expiry > Date.now();
        if (metadata.status === "pending" && unexpired && code && csrf &&
          exposure === exposureVersion.current && document.visibilityState === "visible") {
          disclosure = { code, expiresAt: expiry, csrf };
        }
        notice = metadata.status !== "pending" ? "原邀请状态已核对，请查看当前绑定。"
          : !unexpired ? expiryNotice
          : disclosure ? "本人确认邀请已生成。" : "邀请码已收起。需要时可重新生成邀请。";
      } else {
        if (
          result.id !== command.bindingId ||
          result.status !== "revoked" ||
          result.version !== command.expectedVersion + 1
        )
          throw new Error("撤销回执无法确认，请用原请求核对");
        notice = command.kind === "invitation_revoke" ? inviteRevokeNotice : bindingRevokeNotice;
      }

      if (!recovery.clear(checkpoint)) {
        setMessage("操作已确认，但恢复记录尚未清理。请核对并重试同一操作。");
        return;
      }
      setPending(null);
      setInvitation(acceptedInvitation);
      setPrivateCode(disclosure);
      setMessage(notice);
      // The pending receipt remains the exact revocation target even after the code is hidden.
      if (acceptedInvitation?.status !== "pending") {
        await onComplete(notice).catch(() => setMessage("操作已确认，列表刷新失败，请稍后刷新核对。"));
      }
    } catch (error) {
      if (!active.current) return;
      let settled = false;
      if (retained && command && ownedDefinitiveFailure(error)) {
        const identity = await recovery.check().catch(() => null);
        settled = !!identity && identity.csrf === csrf && recovery.clear(JSON.stringify(command));
      }
      if (!active.current) return;
      if (settled) setPending(null);
      setMessage(`${displayError(error)}${(retained || confirmed.original) && !settled ? "；再次操作将沿用原请求核对。" : ""}`);
    } finally {
      working.current = false;
      if (active.current) setBusy(false);
    }
  }

  async function copyCode() {
    if (!privateCode) return;
    const exposure = exposureVersion.current;
    const stillVisible = () => active.current && exposure === exposureVersion.current &&
      document.visibilityState === "visible" && privateCode.expiresAt > Date.now();
    const checkSession = async () => {
      const identity = await recovery.check().catch(() => null);
      if (!stillVisible()) return false;
      if (identity?.csrf === privateCode.csrf) return true;
      hideCode();
      setMessage("登录状态已改变，请重新登录核对。");
      return false;
    };

    if (!stillVisible()) return;
    setCopyMessage("");
    let result: string;
    try {
      if (typeof navigator.clipboard?.writeText !== "function") {
        setCopyMessage(copyManually);
        return;
      }
      if (!(await checkSession())) return;
      await navigator.clipboard.writeText(privateCode.code);
      result = "邀请码已复制，请交给本人确认。";
    } catch {
      result = copyManually;
    }
    if (stillVisible() && await checkSession()) setCopyMessage(result);
  }

  const promptTitle = prompt?.kind === "invitation_revoke" ? "撤销未使用邀请"
    : prompt?.kind === "revoke" ? `撤销“${person.display_name}”的账号绑定`
    : `邀请“${person.display_name}”本人绑定`;
  const promptDescription = prompt?.original ? `上次结果未知，将沿用“${person.display_name}”的原请求核对。`
    : prompt?.kind === "invite"
      ? "请先核对本人。新邀请码 24 小时有效，原未使用邀请立即失效。本人微信登录并明确确认后，绑定才生效。"
      : "确认后将撤销此操作目标，公开人物资料及历史角色、贡献和优惠券事实保留。";

  return (
    <div className="people-binding-controls">
      <div className="people-row-actions">
        <Button tag="button" type="button" variant="text" theme="primary"
          loading={busy} disabled={busy || !recovery.ready} onClick={() => openOperation()}>
          {busy ? "处理中…" : pending ? "核对绑定原操作"
            : person.has_active_binding ? "撤销账号绑定" : "邀请本人绑定"}
        </Button>
        {invitation?.status === "pending" && (
          <Button tag="button" type="button" variant="text" theme="danger"
            disabled={busy || !recovery.ready || !!pending} onClick={() => openOperation(true)}>
            撤销未使用邀请
          </Button>
        )}
      </div>
      <OwnedRecoveryStatus recovery={recovery} />
      {message && <p role="status" className="field-help">{message}</p>}
      {privateCode && (
        <div className="people-private-invite">
          <label>
            本人确认邀请码
            <ActivityEditorInput readOnly value={privateCode.code} label="本人确认邀请码" />
          </label>
          <p className="field-help">
            有效至{" "}
            {new Date(privateCode.expiresAt).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })}
            。请交给核对后的本人，在小程序“我的权益 → 绑定人物资料”中确认。
          </p>
          <div className="people-row-actions">
            <Button tag="button" type="button" variant="outline" onClick={() => void copyCode()}>
              复制邀请码
            </Button>
            <Button tag="button" type="button" variant="text" onClick={() => {
              hideCode();
              setMessage("邀请码已收起。");
            }}>关闭显示</Button>
          </div>
          {copyMessage && <p role="status" className="field-help">{copyMessage}</p>}
        </div>
      )}
      {prompt && (
        <PeopleReasonDialog title={promptTitle} description={promptDescription}
          originalReason={prompt.original?.reason} onClose={() => setPrompt(null)}
          onConfirm={(reason) => void operate(prompt, reason)} />
      )}
    </div>
  );
}
