"use client";
import { ArrowLeftIcon } from "tdesign-icons-react";
import { Alert, Button, Loading, Tag } from "tdesign-react";
import { ActivityEditorInput } from "@/components/activity-editor-input";
import { AdminDialog } from "@/components/admin-dialog";
import { PrivateMediaUploader } from "@/components/private-media-uploader";
import { OwnedRecoveryStatus } from "@/components/owned-recovery-status";
import { withRequest } from "@/lib/request";
import { uploadActivityImage } from "@/lib/images";
import { useOwnedRecovery } from "@/components/use-owned-recovery";
import {
  ActivityListBackLink,
  ActivityListContextLink,
} from "@/components/activity-list-back-link";
import { useParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { ReviewBlocksEditor, ReviewContentPreview } from "@/components/review-blocks-editor";
import { useEditorLeaveGuard } from "@/components/use-editor-leave-guard";
import {
  api,
  ApiError,
  ownedDefinitiveFailure as definitiveFailure,
  displayError,
  operationHeaders,
  operationKey,
} from "@/lib/api";
import {
  parseManagedReviewRecovery,
  requirePublicationPreview,
  validateReviewDraft,
  type ReviewBlock,
  type ReviewPreviewBlock,
  type ReviewRecovery,
  type ReviewState,
} from "@/lib/managed-review";
import type { InstanceDetail } from "@/lib/types";

export default function PastActivityResourcesPage() {
  const { instanceId } = useParams<{ instanceId: string }>();
  return <ReviewResourceEditor key={instanceId} instanceId={instanceId} />;
}

const privateUploadEnabled = process.env.NEXT_PUBLIC_XIANGWAN_PRIVATE_MEDIA_UPLOAD === "enabled";

function requireReviewState(value: ReviewState) {
  if (!value || !Number.isSafeInteger(value.version) || !Array.isArray(value.blocks)) {
    throw new Error("资料读取结果无效，请重试");
  }
  return value;
}

type ReviewPreview = { title: string; blocks: ReviewPreviewBlock[] } & (
  { kind: "draft"; token: string } | { kind: "published" }
);

function ReviewResourceEditor({ instanceId }: { instanceId: string }) {
  const [state, setState] = useState<ReviewState | null>(null),
    [detail, setDetail] = useState<InstanceDetail | null>(null);
  const [preview, setPreview] = useState<ReviewPreview | null>(null);
  const [previewError, setPreviewError] = useState("");
  const [title, setTitle] = useState(""),
    [blocks, setBlocks] = useState<ReviewBlock[]>([]);
  const [loadRevision, setLoadRevision] = useState(0);
  const [refreshReason, setRefreshReason] = useState<"latest" | "draft-conflict" | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [previewLoading, setPreviewLoading] = useState<ReviewPreview["kind"] | null>(null);
  const [confirmUnpublish, setConfirmUnpublish] = useState(false);
  const writeInFlight = useRef(false);
  const previewRead = useRef<AbortController | null>(null);
  const previewCard = useRef<HTMLElement | null>(null);
  const [pending, setPending] = useState<ReviewRecovery | null>(null),
    [busy, setBusy] = useState(false),
    [uploading, setUploading] = useState(false);
  const [error, setError] = useState(""), [message, setMessage] = useState("");
  const key = `xiangwan-managed-review-v1:${instanceId}`;
  const base = `/instances/${encodeURIComponent(instanceId)}/review-materials`;
  const recovery = useOwnedRecovery(key);
  useEffect(() => () => previewRead.current?.abort(), []);
  useEffect(() => {
    if (!recovery.ready) {
      setPending(null);
      setState(null);
      return;
    }
    const controller = new AbortController();
    setError("");
    void Promise.all([
      api<InstanceDetail>(`/instances/${encodeURIComponent(instanceId)}`, {
        signal: controller.signal,
      }),
      api<ReviewState>(base, { signal: controller.signal }),
    ])
      .then(([d, s]) => {
        if (controller.signal.aborted) return;
        if (d.instance.id !== instanceId) throw new Error("资料加载结果无效");
        requireReviewState(s);
        let pendingTitle = s.title || d.instance.title;
        let pendingBlocks = s.blocks;
        const saved = recovery.raw;
        if (saved) {
          const value = parseManagedReviewRecovery(JSON.parse(saved));
          if (!value || value.action === "selection") {
            recovery.block();
            throw new Error("未完成请求无法恢复，请保留当前页面并联系管理员");
          }
          setPending(value);
          if (value.action === "save") {
            const body = JSON.parse(value.body);
            pendingTitle = body.title;
            pendingBlocks = body.blocks;
          }
        }
        setDetail(d);
        setState(s);
        setTitle(pendingTitle);
        setBlocks(pendingBlocks);
      })
      .catch((reason) => {
        if (!controller.signal.aborted) setError(displayError(reason));
      });
    return () => controller.abort();
  }, [instanceId, base, recovery, loadRevision]);
  const dirty =
    !!state &&
    (title.trim() !== (state.title || detail?.instance.title || "") ||
      JSON.stringify(blocks) !== JSON.stringify(state.blocks));
  const locked = !recovery.ready || busy || uploading || !!pending || !state || !!refreshReason || refreshing;
  useEditorLeaveGuard({ dirty, pending: !!pending, busy: busy || uploading });

  function clearPreview() {
    previewRead.current?.abort();
    previewRead.current = null;
    setPreviewLoading(null);
    setPreviewError("");
    setPreview(null);
  }

  function revealPreview() {
    previewCard.current?.focus({ preventScroll: true });
    previewCard.current?.scrollIntoView({ block: "start" });
  }

  function applyServerState(value: ReviewState) {
    setState(value);
    setTitle(value.title || detail?.instance.title || "");
    setBlocks(value.blocks);
  }

  async function submit(action: ReviewRecovery["action"]) {
    if (!recovery.ready || writeInFlight.current || uploading || !state || refreshReason || refreshing) return;
    if (!pending && action === "unpublish" && dirty) {
      setError("有未保存修改，请先保存草稿后再取消发布。");
      return;
    }
    let request = pending;
    if (!request) {
      if (action === "publish" && (dirty || preview?.kind !== "draft" || previewRead.current)) return;
      if (action === "save") {
        const problem = validateReviewDraft(title, blocks);
        if (problem) {
          setError(problem);
          return;
        }
      }
      request = {
        action,
        operation: operationKey(),
        body: JSON.stringify({
          expected_version: state.version,
          expected_target_version: state.expected_target_version,
          ...(action === "publish" && preview?.kind === "draft" ? { expected_preview_token: preview.token } : {}),
          ...(action === "save" ? { title: title.trim(), blocks } : {}),
        }),
      };
      try {
        recovery.write(JSON.stringify(request));
      } catch {
        setError("无法保存重试记录，请允许浏览器使用会话存储后再操作");
        return;
      }
      setPending(request);
    }
    writeInFlight.current = true;
    clearPreview();
    setBusy(true);
    setError("");
    setMessage("");
    let confirmed = false;
    try {
      const receipt = await recovery.request<ReviewState>(
        base + (request.action === "save" ? "" : `/${request.action}`),
        {
          method: request.action === "save" ? "PUT" : "POST",
          headers: operationHeaders(request.operation),
          body: request.body,
        },
      );
      requireReviewState(receipt);
      confirmed = true;
      if (!recovery.clear(JSON.stringify(request))) {
        setError("操作结果已返回，但恢复记录尚未清理。请核对原操作并重试；当前输入已保留。");
        return;
      }
      setPending(null);
      applyServerState(receipt.version >= state.version ? receipt : state);
      // Reconcile a recovered old receipt with any newer state before another write.
      const fresh = requireReviewState(await recovery.request<ReviewState>(base));
      applyServerState(fresh);
      setMessage(
        request.action === "save"
          ? "草稿已保存，预览确认后可发布。"
          : request.action === "publish"
            ? "回顾已发布，小程序往期列表与引用已同步。"
            : "已取消发布，小程序入口和引用已隐藏。",
      );
    } catch (reason) {
      if (confirmed) {
        setRefreshReason("latest");
        setError("操作已确认，但最新资料读取失败，请读取最新版本后继续。");
      } else if (definitiveFailure(reason)) {
        if (!recovery.clear(JSON.stringify(request))) {
          setError("操作结果已返回，但恢复记录尚未清理。请核对原操作并重试；当前输入已保留。");
          return;
        }
        setPending(null);
        if (request.action === "publish" && reason instanceof ApiError && reason.status === 409 &&
          (reason.data as { reason?: string } | undefined)?.reason === "review_preview_changed") {
          setPreviewError("公开照片设置已更新，请重新预览后发布。");
          revealPreview();
          return;
        }
        const keepDraft = request.action === "save";
        setRefreshReason(keepDraft ? "draft-conflict" : "latest");
        setError(keepDraft
          ? `${displayError(reason)}。当前编辑内容已保留，请读取最新版本后再保存。`
          : `${displayError(reason)}。请读取最新资料，核对后再操作。`);
      } else setError(`${displayError(reason)}。请求结果尚未确认，请重试原请求。`);
    } finally {
      writeInFlight.current = false;
      setBusy(false);
    }
  }

  function beginPreview(kind: ReviewPreview["kind"]) {
    clearPreview();
    const controller = new AbortController();
    previewRead.current = controller;
    setPreviewLoading(kind);
    setError("");
    return controller;
  }

  function endPreview(controller: AbortController) {
    if (previewRead.current === controller) {
      previewRead.current = null;
      setPreviewLoading(null);
    }
  }

  async function viewDraft() {
    if (locked || dirty || !state?.draft_relation_id) return;
    const controller = beginPreview("draft");
    revealPreview();
    try {
      const fresh = requireReviewState(await recovery.request<ReviewState>(`${base}?preview=publication`, {
        signal: controller.signal,
      }));
      if (controller.signal.aborted) return;
      if (fresh.version !== state.version || fresh.expected_target_version !== state.expected_target_version ||
        fresh.draft_relation_id !== state.draft_relation_id) {
        applyServerState(fresh);
        setPreviewError("草稿已更新，请核对最新内容并重新预览。");
        return;
      }
      const projected = requirePublicationPreview(fresh.publication_preview);
      setPreview({ kind: "draft", title: fresh.title, ...projected });
    } catch (reason) {
      if (!controller.signal.aborted) setPreviewError(displayError(reason));
    } finally {
      endPreview(controller);
    }
  }

  async function viewPublished() {
    if (locked) return;
    const controller = beginPreview("published");
    try {
      const envelope = await withRequest(
        `/api/v1/xiangwan/instances/${encodeURIComponent(instanceId)}/review`,
        { credentials: "omit", cache: "no-store", signal: controller.signal },
        async (result) => {
          const body = await result.json();
          if (!result.ok || body.code !== 0 || !Array.isArray(body.data?.documents))
            throw new Error("公开回顾暂不可用，请刷新核对发布状态");
          return body;
        },
      );
      type PublicBlock = {
        type: string;
        text?: string;
        label?: string;
        external_url?: string;
        media_path?: string;
        is_cover?: boolean;
        availability: string;
        video_channel?: ReviewBlock["video_channel"];
      };
      const documents = envelope.data.documents as { scope?: string; title?: string; blocks: PublicBlock[] }[];
      const projected: ReviewPreviewBlock[] = [];
      for (const doc of documents)
        for (const block of doc.blocks) {
          if (block.availability !== "available") continue;
          if (block.type === "text" || block.type === "heading")
            projected.push({ type: block.type === "heading" ? "title" : "text", text: block.text });
          else if (block.type === "image")
            projected.push({
              type: "image_group",
              is_cover: block.is_cover,
              images: [{ url: block.external_url || block.media_path || "", caption: block.label }],
            });
          else if (block.type === "video" || block.type === "link")
            projected.push({
              type: block.type === "video" || block.video_channel ? "video" : "link",
              title: block.label,
              url: block.external_url || block.media_path,
              video_channel: block.video_channel,
            });
        }
      if (!controller.signal.aborted) {
        const mainDocument = documents.find((doc) => doc.scope === "instance_review") ?? documents[0];
        setPreview({ kind: "published", title: mainDocument?.title || envelope.data.instance_title, blocks: projected });
        revealPreview();
      }
    } catch (reason) {
      if (!controller.signal.aborted) {
        setPreviewError(displayError(reason));
        revealPreview();
      }
    } finally {
      endPreview(controller);
    }
  }
  async function refreshVersion() {
    if (writeInFlight.current || pending || refreshing || !refreshReason) return;
    clearPreview();
    setRefreshing(true);
    try {
      const fresh = requireReviewState(await recovery.request<ReviewState>(base));
      if (refreshReason === "draft-conflict") setState(fresh);
      else applyServerState(fresh);
      setRefreshReason(null);
      setError("");
      setMessage(refreshReason === "draft-conflict"
        ? "已读取服务器最新版本，当前输入保留。请核对后重新保存草稿。"
        : "已读取最新资料。");
    } catch (reason) {
      setError(displayError(reason));
    } finally {
      setRefreshing(false);
    }
  }
  return (
    <div className="page-content">
      <ActivityListBackLink fallbackHref="/past-activities" className="back-link">
        <ArrowLeftIcon aria-hidden="true" /> 返回往期活动
      </ActivityListBackLink>
      <div className="panel-head">
        <div>
          <h1>往期资料</h1>
          {state && <div className="review-page-status">
            <span>{detail?.instance.title}</span>
            <Tag variant="light" theme={state.published_relation_id && !state.has_unpublished_changes ? "success" : "default"}>
              {state.published_relation_id
                ? state.has_unpublished_changes ? "有待发布修改" : "已发布"
                : state.draft_relation_id ? "未发布草稿" : "尚未整理"}
            </Tag>
          </div>}
        </div>
        <ActivityListContextLink path={`/activities/${instanceId}`} fallbackHref="/past-activities">
          维护活动
        </ActivityListContextLink>
      </div>
      <OwnedRecoveryStatus recovery={recovery} />
      {error && (
        <div role="alert" className="inline-message error">
          {error}
        </div>
      )}
      {message && (
        <div role="status" className="inline-message success">
          {message}
        </div>
      )}
      {refreshReason && state && !pending && (
        <Button tag="button" type="button" variant="outline" loading={refreshing}
          disabled={busy || !recovery.ready}
          onClick={() => void refreshVersion()}
        >
          {refreshReason === "draft-conflict" ? "读取最新版本并保留输入" : "读取最新资料"}
        </Button>
      )}
      {pending && (
        <div className="inline-message info review-pending-notice">
          存在尚未确认的
          {pending.action === "save"
            ? "保存草稿"
            : pending.action === "publish"
              ? "发布"
              : "取消发布"}
          请求，编辑已锁定。
          <Button tag="button" type="button" variant="outline" loading={busy}
            disabled={busy || !recovery.ready}
            onClick={() => void submit(pending.action)}
          >
            重试原请求
          </Button>
        </div>
      )}
      {!state && recovery.ready && (error
        ? <Button tag="button" type="button" variant="outline" onClick={() => setLoadRevision((value) => value + 1)}>
            重试读取往期资料
          </Button>
        : <div role="status"><Loading size="small" text="正在加载往期资料…" /></div>)}
      {state && (
        <div className="activity-editor-layout">
          <section className="panel review-editor-panel">
            <div className="panel-head">
              <div>
                <h2>
                  {state.draft_relation_id || state.published_relation_id
                    ? "编辑活动资料"
                    : "新增活动资料"}
                </h2>
                <p>保存草稿 → 预览 → 发布。修改草稿期间，线上继续显示上次发布版本。</p>
                {!state.published_relation_id && (
                  <p>
                    历史已公开回顾仍保留，可点击“查看回顾”核对；新资料仅在明确发布后替换公开版本。
                  </p>
                )}
                <p>本期发布的图片可供同系列新活动在“往期精彩”中选用，自动引用前三张公开图片。</p>
                {state.published_relation_id && <p>发布预览会应用已整理的顺序、隐藏状态和封面。新增照片依次排在已整理的照片之后。</p>}
              </div>
            </div>
            <div className="review-editor-body">
              <label>
                回顾标题
                <ActivityEditorInput
                  label="回顾标题"
                  value={title}
                  maxLength={160}
                  disabled={locked}
                  onChange={(value) => {
                    setTitle(value);
                    clearPreview();
                  }}
                />
              </label>
              <ReviewBlocksEditor
                uploadImage={async (file) => {
                  const identity = await recovery.check();
                  const url = await uploadActivityImage(file, {
                    "X-Xiangwan-CSRF-Token": identity.csrf,
                  });
                  await recovery.check();
                  return url;
                }}
                blocks={blocks}
                disabled={locked}
                onChange={(next) => {
                  setBlocks(next);
                  clearPreview();
                }}
                onError={setError}
                onBusy={setUploading}
              />
              {privateUploadEnabled && <PrivateMediaUploader
                key={instanceId}
                instanceId={instanceId}
                disabled={locked || blocks.length >= 20}
                onBusy={setUploading}
                onAdd={(block) => {
                  setBlocks((current) => [...current, block]);
                  clearPreview();
                }}
              />}
              <div className="detail-block-toolbar review-workflow-actions" role="group" aria-label="回顾发布操作">
                <Button tag="button" type="button" variant={dirty ? "base" : "outline"} theme={dirty ? "primary" : "default"}
                  disabled={locked || !dirty}
                  onClick={() => void submit("save")}
                >
                  保存草稿
                </Button>
                <Button tag="button" type="button" variant={!dirty && preview?.kind !== "draft" && state.draft_relation_id ? "base" : "outline"}
                  loading={previewLoading === "draft"}
                  disabled={locked || dirty || !state.draft_relation_id || previewLoading === "draft"}
                  onClick={() => void viewDraft()}
                >
                  预览
                </Button>
                <Button tag="button" type="button" theme="primary"
                  disabled={
                    locked ||
                    dirty ||
                    preview?.kind !== "draft" ||
                    !state.draft_relation_id ||
                    (!state.has_unpublished_changes && !!state.published_relation_id)
                  }
                  onClick={() => void submit("publish")}
                >
                  {state.published_relation_id ? "更新发布" : "发布"}
                </Button>
                <Button tag="button" type="button" variant="outline" loading={previewLoading === "published"}
                  disabled={locked || previewLoading === "published"}
                  onClick={() => void viewPublished()}
                >
                  查看回顾
                </Button>
                {state.published_relation_id && (
                  <Button tag="button" type="button" theme="danger" variant="text"
                    disabled={locked || dirty}
                    onClick={() => setConfirmUnpublish(true)}
                  >
                    取消发布
                  </Button>
                )}
              </div>
              {dirty && <p className="brand-hero-hint">有未保存修改，请先保存草稿。</p>}
              {state.published_relation_id && (
                <p>
                  <ActivityListContextLink
                    path={`/past-activities/${instanceId}/photos`}
                    fallbackHref="/past-activities"
                  >
                    整理已发布照片
                  </ActivityListContextLink>
                </p>
              )}
            </div>
          </section>
          <aside className="editor-side-column">
            <section className="brand-preview-card review-preview-card" ref={previewCard} tabIndex={-1} aria-label="回顾预览">
              <div className="preview-head">
                <b>回顾预览</b>
                <Tag
                  size="small"
                  theme={preview?.kind === "draft" ? "primary" : preview?.kind === "published" ? "success" : "default"}
                  variant="light"
                >
                  {previewLoading ? "正在读取" : preview?.kind === "published" ? "当前公开版本" : preview?.kind === "draft" ? "即将发布" : "当前输入"}
                </Tag>
              </div>
              {previewError && <div className="review-preview-status" role="alert"><Alert theme="error" message={previewError} /></div>}
              {previewLoading ? <div className="review-preview-status" role="status">
                <Loading size="small" text={previewLoading === "draft" ? "正在读取发布预览…" : "正在读取公开回顾…"} />
              </div> : (
                <ReviewContentPreview
                  instanceId={instanceId}
                  title={preview?.title || title}
                  blocks={preview?.blocks || blocks}
                  emptyDescription={preview ? "此版本暂无可见内容" : undefined}
                />
              )}
            </section>
          </aside>
        </div>
      )}
      {confirmUnpublish && <AdminDialog title="取消发布回顾" onClose={() => setConfirmUnpublish(false)}>
        <p>取消发布后，小程序往期列表和引用本期的往期精彩会隐藏，草稿仍可编辑。</p>
        <div className="detail-block-toolbar review-workflow-actions">
          <Button tag="button" type="button" variant="outline" onClick={() => setConfirmUnpublish(false)}>返回</Button>
          <Button tag="button" type="button" theme="danger" onClick={() => {
            setConfirmUnpublish(false);
            void submit("unpublish");
          }}>确认取消发布</Button>
        </div>
      </AdminDialog>}
    </div>
  );
}
