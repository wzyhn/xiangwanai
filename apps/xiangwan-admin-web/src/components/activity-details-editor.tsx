"use client";
import { OwnedRecoveryStatus } from "@/components/owned-recovery-status";
import { useOwnedRecovery } from "@/components/use-owned-recovery";
import { useEffect, useRef, useState } from "react";
import { Button } from "tdesign-react";
import { EditIcon } from "tdesign-icons-react";
import { AdminDialog } from "./admin-dialog";
import { ownedDefinitiveFailure as definitiveFailure, displayError, operationKey } from "@/lib/api";
import {
  canonicalDetailBlocks,
  isDetailBlockList,
  serializeDetailBlocks,
  validateDetailBlocks,
} from "@/lib/detail-blocks";
import type { Instance, InstanceDetailBlock } from "@/lib/types";
import { useEditorLeaveGuard } from "./use-editor-leave-guard";
import { DetailBlocksEditor } from "./detail-blocks-editor";
import { ActivityDetailContent } from "./activity-detail-content";
import { uploadActivityImage } from "@/lib/images";

type Pending = {
  operation: string;
  body: { detail_blocks: InstanceDetailBlock[]; expected_presentation_revision: number };
};
const key = (id: string) => `xiangwan-admin:activity-details:${id}:v1`;
function readPending(raw: string | null): Pending | null {
  try {
    const value = JSON.parse(raw || "null") as Pending | null;
    return value &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
        value.operation,
      ) &&
      Number.isSafeInteger(value.body.expected_presentation_revision) &&
      value.body.expected_presentation_revision > 0 &&
      isDetailBlockList(value.body.detail_blocks) &&
      !validateDetailBlocks(value.body.detail_blocks)
      ? value
      : null;
  } catch {
    return null;
  }
}
export function ActivityDetailsEditor({
  instance,
  disabled,
  onEditingChange,
  onBusyChange,
  onPreviewChange,
  onSaved,
}: {
  instance: Instance;
  disabled: boolean;
  onEditingChange: (value: boolean) => void;
  onBusyChange: (value: boolean) => void;
  onPreviewChange: (blocks: InstanceDetailBlock[]) => void;
  onSaved: () => Promise<void>;
}) {
  const recovery = useOwnedRecovery(key(instance.id));
  const [editing, setEditing] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [blocks, setBlocks] = useState<InstanceDetailBlock[]>([]);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const [notice, setNotice] = useState("");
  const [baseline, setBaseline] = useState<InstanceDetailBlock[]>([]);
  const dirty =
    editing &&
    JSON.stringify(serializeDetailBlocks(blocks)) !==
      JSON.stringify(serializeDetailBlocks(baseline));
  useEditorLeaveGuard({ dirty, pending: !!pending, busy: saving || uploading });
  const snapshot = useRef(instance.presentation_revision || 1);
  const callbacks = useRef({ onEditingChange, onPreviewChange });
  useEffect(() => {
    callbacks.current = { onEditingChange, onPreviewChange };
  });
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
      setBlocks(recovered.body.detail_blocks);
      setEditing(true);
      callbacks.current.onEditingChange(true);
      callbacks.current.onPreviewChange(recovered.body.detail_blocks);
      setNotice("上次保存结果未知，已恢复原内容。请核对并使用原操作重试。");
    }
  }, [instance.id, recovery]);
  function change(next: InstanceDetailBlock[]) {
    setBlocks(next);
    onPreviewChange(next);
  }
  function start() {
    if (!recovery.ready) return;
    snapshot.current = instance.presentation_revision || 1;
    const initial = canonicalDetailBlocks(instance.detail_blocks || []);
    setBaseline(initial);
    change(initial);
    setEditing(true);
    onEditingChange(true);
    setNotice("");
  }
  function discardChanges() {
    setConfirmDiscard(false);
    onPreviewChange(canonicalDetailBlocks(instance.detail_blocks || []));
    setEditing(false);
    onEditingChange(false);
    setNotice("");
  }
  async function save() {
    if (!recovery.ready || saving || uploading || (!pending && disabled)) return;
    const serialized = pending?.body.detail_blocks || serializeDetailBlocks(blocks);
    const error = validateDetailBlocks(serialized);
    if (error) {
      setNotice(error);
      return;
    }
    const request = pending || {
      operation: operationKey(),
      body: { detail_blocks: serialized, expected_presentation_revision: snapshot.current },
    };
    try {
      recovery.write(JSON.stringify(request));
    } catch {
      setNotice("无法保存操作恢复记录，尚未提交。请允许本会话存储后重试。");
      return;
    }
    setPending(request);
    setSaving(true);
    onBusyChange(true);
    setNotice("");
    let confirmed = false;
    try {
      const result = await recovery.request<Instance>(`/instances/${instance.id}`, {
        method: "PATCH",
        headers: await recovery.headers(request.operation),
        body: JSON.stringify(request.body),
      });
      const receivedBlocks = result?.detail_blocks ?? [];
      const expectedRevision = request.body.expected_presentation_revision;
      if (
        !result ||
        result.id !== instance.id ||
        (result.presentation_revision !== expectedRevision &&
          result.presentation_revision !== expectedRevision + 1) ||
        !isDetailBlockList(receivedBlocks) ||
        JSON.stringify(serializeDetailBlocks(receivedBlocks)) !==
          JSON.stringify(request.body.detail_blocks)
      ) {
        throw new Error("活动详情回执与原请求不一致");
      }
      confirmed = true;
      try {
        if (!recovery.clear(JSON.stringify(request))) {
          setNotice("保存已确认，恢复记录尚未清理；请核对原操作并重试，当前内容已保留。");
          return;
        }
      } catch {
        /* A retained confirmed receipt remains replay-safe. */
      }
      setPending(null);
      setEditing(false);
      onEditingChange(false);
      await onSaved();
      setNotice("活动详情已保存。");
    } catch (reason) {
      if (confirmed) {
        setNotice("活动详情已保存，页面刷新失败，请重新加载核对。");
      } else if (definitiveFailure(reason)) {
        try {
          if (!recovery.clear(JSON.stringify(request))) {
            setNotice("原请求已被拒绝，但恢复记录尚未清理；请核对原操作并重试。");
            return;
          }
        } catch {
          /* Keep the exact rejected operation if storage is unavailable. */
        }
        setPending(null);
        setNotice(`${displayError(reason)} 编辑内容已保留；取消后重新编辑可读取最新版本。`);
        try {
          await onSaved();
        } catch {
          setNotice(`${displayError(reason)} 编辑内容已保留；请取消编辑并刷新后重试。`);
        }
      } else setNotice("保存结果未知，当前内容已冻结。再次保存或刷新后重试会沿用原操作和版本。");
    } finally {
      setSaving(false);
      onBusyChange(false);
    }
  }
  return (
    <section className="panel activity-editor-section" id="activity-details">
      <div className="panel-head">
        <div>
          <h2>活动详情</h2>
          <p>标题、文本、图片组和链接按顺序展示；基础字段在上方统一维护。</p>
        </div>
        {!editing && (
          <Button
            tag="button"
            type="button"
            variant="outline"
            icon={<EditIcon aria-hidden="true" />}
            disabled={!recovery.ready || disabled}
            onClick={start}
          >
            编辑活动详情
          </Button>
        )}
      </div>
      <div className="activity-details-body">
        <OwnedRecoveryStatus recovery={recovery} />
        {notice && (
          <p className="form-message" role="status">
            {notice}
          </p>
        )}
        {editing ? (
          <>
            <p className="brand-hero-hint">
              {instance.status === "published"
                ? "已发布活动保存详情后立即更新小程序公开展示。"
                : "先保存活动详情，校对右侧预览，再通过发布入口发布活动。"}
            </p>
            <DetailBlocksEditor
              uploadImage={async (file) => {
                const identity = await recovery.check();
                const url = await uploadActivityImage(file, {
                  "X-Xiangwan-CSRF-Token": identity.csrf,
                });
                await recovery.check();
                return url;
              }}
              blocks={blocks}
              coverImageUrl={instance.cover_image_url || ""}
              onChange={change}
              disabled={!recovery.ready || saving || !!pending}
              onError={setNotice}
              onBusyChange={(busy) => {
                setUploading(busy);
                onBusyChange(busy);
              }}
            />
            <div className="detail-block-toolbar detail-block-actions">
              <Button
                tag="button"
                type="button"
                variant="outline"
                disabled={!recovery.ready || saving || uploading || !!pending}
                onClick={() => (dirty ? setConfirmDiscard(true) : discardChanges())}
              >
                取消编辑
              </Button>
              <Button
                tag="button"
                type="button"
                theme="primary"
                loading={saving}
                disabled={!recovery.ready || saving || uploading || (!pending && disabled)}
                onClick={() => void save()}
              >
                {saving ? "正在保存…" : pending ? "核对原操作并重试" : "保存活动详情"}
              </Button>
            </div>
          </>
        ) : (instance.detail_blocks || []).length ? (
          <ActivityDetailContent blocks={instance.detail_blocks || []} />
        ) : (
          <p className="brand-hero-hint">尚未添加活动详情，点击“编辑活动详情”添加内容。</p>
        )}
        {confirmDiscard && (
          <AdminDialog
            title="放弃详情修改"
            placement="compact"
            onClose={() => setConfirmDiscard(false)}
          >
            <p>确认后会恢复到已保存的活动详情。</p>
            <div className="admin-dialog-actions">
              <Button
                tag="button"
                type="button"
                variant="outline"
                onClick={() => setConfirmDiscard(false)}
              >
                继续编辑
              </Button>
              <Button tag="button" type="button" theme="danger" onClick={discardChanges}>
                放弃修改
              </Button>
            </div>
          </AdminDialog>
        )}
      </div>
    </section>
  );
}
