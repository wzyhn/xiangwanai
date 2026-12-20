"use client";
import { OwnedRecoveryStatus } from "@/components/owned-recovery-status";
import { useOwnedRecovery } from "@/components/use-owned-recovery";
import { useEditorLeaveGuard, discardEditingPrompt } from "./use-editor-leave-guard";
import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Button } from "tdesign-react";
import {
  ownedDefinitiveFailure as definitiveFailure,
  displayError,
  operationKey,
} from "@/lib/api";
import { isLeaderDraftList, leaderPayload, validateLeaders } from "@/lib/leaders";
import type { InstanceLeader, InstanceLeaders, LeaderAssignment } from "@/lib/types";
import { LeaderListEditor } from "./leader-fields";
import { LeaderPreview } from "./leader-preview";
import { AdminDialog } from "./admin-dialog";

type Pending = {
  operation: string;
  body: { expected_version: number; items: LeaderAssignment[] };
  draft: InstanceLeader[];
};
const storageKey = (id: string) => `xiangwan-admin:instance-leaders:${id}:v1`;
function readPending(raw: string | null): Pending | null {
  try {
    const value = JSON.parse(raw || "null") as Pending | null;
    return value &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
        value.operation,
      ) &&
      Number.isSafeInteger(value.body.expected_version) &&
      value.body.expected_version >= 0 &&
      isLeaderDraftList(value.draft) &&
      !validateLeaders(value.draft) &&
      JSON.stringify(leaderPayload(value.draft)) === JSON.stringify(value.body.items)
      ? value
      : null;
  } catch {
    return null;
  }
}

export function ActivityLeadersEditor({
  instanceId,
  disabled,
  onEditingChange,
  onPreviewChange,
}: {
  instanceId: string;
  disabled: boolean;
  onEditingChange: (value: boolean) => void;
  onPreviewChange: (items: InstanceLeader[]) => void;
}) {
  const recovery = useOwnedRecovery(storageKey(instanceId));
  const [saved, setSaved] = useState<InstanceLeaders | null>(null);
  const [draft, setDraft] = useState<InstanceLeader[]>([]);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const [notice, setNotice] = useState("");
  const [loadError, setLoadError] = useState("");
  const [baseline, setBaseline] = useState<InstanceLeader[]>([]);
  const [discardConfirm, setDiscardConfirm] = useState(false);
  const dirty =
    editing && JSON.stringify(leaderPayload(draft)) !== JSON.stringify(leaderPayload(baseline));
  useEditorLeaveGuard({ dirty, pending: !!pending, busy: saving });
  const version = useRef(0);
  const readRequest = useRef<AbortController | null>(null);
  const writeInFlight = useRef(false);
  const callbacks = useRef({ onEditingChange, onPreviewChange });
  useEffect(() => {
    callbacks.current = { onEditingChange, onPreviewChange };
  });
  const load = useCallback(
    async (updatePreview = true) => {
      readRequest.current?.abort();
      const request = new AbortController();
      readRequest.current = request;
      try {
        const result = await recovery.request<InstanceLeaders>(`/instances/${instanceId}/leaders`, {
          signal: request.signal,
        });
        if (request.signal.aborted) return;
        if (!result || !Number.isSafeInteger(result.version) || result.version < 0 || !isLeaderDraftList(result.items)) {
          throw new Error("领队名单读取结果无效，请重新加载。");
        }
        setSaved(result);
        setLoadError("");
        if (updatePreview) callbacks.current.onPreviewChange(result.items);
      } catch (reason) {
        if (!request.signal.aborted) throw reason;
      } finally {
        if (readRequest.current === request) readRequest.current = null;
      }
    },
    [instanceId, recovery],
  );
  useEffect(() => {
    if (!recovery.ready) {
      setPending(null);
      setEditing(false);
      return;
    }
    const recovered = readPending(recovery.raw);
    if (recovery.raw && !recovered) {
      recovery.block();
      return;
    }
    if (recovered) {
      setPending(recovered);
      setDraft(recovered.draft);
      setEditing(true);
      callbacks.current.onEditingChange(true);
      callbacks.current.onPreviewChange(recovered.draft);
      setNotice("上次保存结果未知，已恢复原内容；请使用原操作重试。");
    }
    void load(!recovered).catch((reason) => setLoadError(displayError(reason)));
    return () => readRequest.current?.abort();
  }, [load, recovery]);
  function change(items: InstanceLeader[]) {
    setDraft(items);
    onPreviewChange(items);
  }
  function start() {
    if (!recovery.ready || disabled || saving || loadError || !saved) return;
    version.current = saved.version;
    setBaseline(saved.items);
    change(saved.items);
    setEditing(true);
    onEditingChange(true);
    setNotice("");
  }
  function discard() {
    setDiscardConfirm(false);
    setEditing(false);
    onEditingChange(false);
    onPreviewChange(saved?.items || []);
    setNotice("");
  }
  const saveDisabled = !recovery.ready || saving || (!pending && (disabled || !!loadError));
  async function save() {
    if (saveDisabled || writeInFlight.current) return;
    const error = validateLeaders(draft);
    if (error) {
      setNotice(error);
      return;
    }
    const request = pending || {
      operation: operationKey(),
      body: { expected_version: version.current, items: leaderPayload(draft) },
      draft,
    };
    const raw = JSON.stringify(request);
    try {
      recovery.write(raw);
    } catch {
      setNotice("无法保存操作恢复记录，尚未提交。请允许本会话存储后重试。");
      return;
    }
    writeInFlight.current = true;
    readRequest.current?.abort();
    setPending(request);
    setSaving(true);
    setNotice("");
    let confirmed = false;
    try {
      const result = await recovery.request<InstanceLeaders>(`/instances/${instanceId}/leaders`, {
        method: "PUT",
        headers: await recovery.headers(request.operation),
        body: JSON.stringify(request.body),
      });
      if (!result || result.version !== request.body.expected_version + 1 ||
        !isLeaderDraftList(result.items) ||
        JSON.stringify(leaderPayload(result.items)) !== JSON.stringify(request.body.items)) {
        throw new Error("领队保存回执与原请求不一致");
      }
      confirmed = true;
      if (!recovery.clear(raw)) {
        setNotice("保存已确认，恢复记录尚未清理。请核对原请求。");
        return;
      }
      setPending(null);
      setEditing(false);
      onEditingChange(false);
      await load();
      setNotice("本场领队已保存。");
    } catch (reason) {
      if (confirmed) {
        setLoadError(displayError(reason));
        setNotice("本场领队已保存，请重新加载领队核对最新名单。");
      } else if (!pending && definitiveFailure(reason)) {
        if (!recovery.clear(raw)) {
          setNotice("本次请求已被拒绝，恢复记录尚未清理。当前输入已保留。");
          return;
        }
        setPending(null);
        setNotice(`${displayError(reason)} 编辑内容已保留，请取消后重新编辑读取最新版本。`);
        try {
          await load(false);
        } catch {
          setLoadError("读取最新版本失败，请刷新后核对。");
        }
      } else {
        setNotice(`${displayError(reason)}。保存结果未知，当前内容已冻结。请核对原请求。`);
      }
    } finally {
      writeInFlight.current = false;
      setSaving(false);
    }
  }
  return (
    <section className="panel activity-editor-section" id="activity-leaders">
      <div className="panel-head">
        <div>
          <h2>本场领队</h2>
          <p>从已有用户选择，仅设置本期身份、说明、标签与展示顺序。</p>
        </div>
        {!editing && (
          <Button
            tag="button"
            type="button"
            variant="outline"
            disabled={!recovery.ready || disabled || saving || !saved || !!loadError}
            onClick={start}
          >
            编辑本场领队
          </Button>
        )}
      </div>
      <div className="activity-leaders-body">
        {loadError && (
          <div role="alert">
            <Alert theme="error" message={loadError}
              operation={<Button tag="button" type="button" variant="text" disabled={!recovery.ready || saving}
                onClick={() => void load(!editing).catch((reason) => setLoadError(displayError(reason)))}>
                重新加载领队
              </Button>} />
          </div>
        )}
        <OwnedRecoveryStatus recovery={recovery} />
        {notice && (
          <p className="inline-message" role="status">
            {notice}
          </p>
        )}
        {editing ? (
          <>
            <LeaderListEditor
              items={draft}
              disabled={!recovery.ready || disabled || saving || !!pending}
              onChange={change}
            />
            <div className="editor-actions leader-editor-actions">
              <Button
                tag="button"
                type="button"
                theme="primary"
                loading={saving}
                disabled={saveDisabled}
                onClick={() => void save()}
              >
                {saving ? "保存中…" : pending ? "使用原操作重试" : "保存本场领队"}
              </Button>
              <Button
                tag="button"
                type="button"
                variant="outline"
                disabled={!recovery.ready || saving || !!pending}
                onClick={() => {
                  if (dirty) setDiscardConfirm(true);
                  else discard();
                }}
              >
                取消编辑
              </Button>
            </div>
          </>
        ) : saved ? (
          saved.items.length ? (
            <LeaderPreview items={saved.items} />
          ) : (
            <p className="empty-state compact">尚未添加本场领队，小程序将隐藏此模块。</p>
          )
        ) : (
          !loadError && <p>正在读取领队…</p>
        )}
      </div>
      {discardConfirm && (
        <AdminDialog title="确认放弃领队修改" placement="compact" onClose={() => setDiscardConfirm(false)}>
          <p>{discardEditingPrompt}</p>
          <div className="admin-dialog-actions">
            <Button tag="button" type="button" variant="outline" onClick={() => setDiscardConfirm(false)}>继续编辑</Button>
            <Button tag="button" type="button" theme="danger" onClick={discard}>放弃修改</Button>
          </div>
        </AdminDialog>
      )}
    </section>
  );
}
