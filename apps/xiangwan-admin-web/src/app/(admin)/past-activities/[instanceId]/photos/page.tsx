"use client";
import { OwnedRecoveryStatus } from "@/components/owned-recovery-status";
import { useOwnedRecovery } from "@/components/use-owned-recovery";
import { ActivitySelect } from "@/components/activity-select";
import { AdminDialog } from "@/components/admin-dialog";
import { Alert, Button, Image, Loading, Tag } from "tdesign-react";
import { ArrowDownIcon, ArrowLeftIcon, ArrowUpIcon, BrowseOffIcon, ImageIcon, RefreshIcon } from "tdesign-icons-react";
import { useEditorLeaveGuard } from "@/components/use-editor-leave-guard";
import { ActivityListBackLink, ActivityListContextLink } from "@/components/activity-list-back-link";
import { useParams, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  ApiError,
  ownedDefinitiveFailure,
  displayError,
  operationHeaders,
  operationKey,
} from "@/lib/api";
import {
  clearPendingPhotoCuration,
  parsePendingPhotoCuration,
  readPendingPhotoCuration,
  savePendingPhotoCuration,
  type PendingPhotoCuration,
} from "@/lib/photo-curation-recovery";
import type { InstanceDetail } from "@/lib/types";

type ReviewDocument = { relation_id: string; session_id?: string; title: string };
type Photo = { block_id: string; url?: string; file_id?: string };
type PhotoCurationView = {
  relation_id: string;
  instance_id: string;
  session_id?: string;
  title: string;
  version: number;
  original_photos: Photo[];
  ordered_block_ids: string[];
  cover_block_id?: string;
};
type PhotoCurationReceipt = {
  relation_id: string;
  version: number;
  ordered_block_ids: string[];
  cover_block_id?: string;
};
type Confirmation = { kind: "refresh" | "hide-all" | "clear" } | { kind: "switch"; relationId: string };
const relationUUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

function move(ids: string[], id: string, direction: -1 | 1): string[] {
  const index = ids.indexOf(id);
  const next = index + direction;
  if (index < 0 || next < 0 || next >= ids.length) return ids;
  const result = [...ids];
  [result[index], result[next]] = [result[next], result[index]];
  return result;
}

export default function PastActivityPhotosPage() {
  const { instanceId } = useParams<{ instanceId: string }>();
  return <PhotoCurationEditor key={instanceId} instanceId={instanceId} />;
}

function PhotoCurationEditor({ instanceId }: { instanceId: string }) {
  const operationGuard = useOwnedRecovery(`xiangwan-admin:photo-curation-scope:${instanceId}`);
  const api = operationGuard.request;
  const requestedRelation = useSearchParams().get("relation_id") || "";
  const rememberedRelation = useRef(relationUUID.test(requestedRelation) ? requestedRelation : "");
  const [instance, setInstance] = useState<InstanceDetail | null>(null);
  const [documents, setDocuments] = useState<ReviewDocument[]>([]);
  const [relationId, setRelationId] = useState("");
  const [view, setView] = useState<PhotoCurationView | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [coverBlockID, setCoverBlockID] = useState("");
  const [pending, setPending] = useState<PendingPhotoCuration | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [loading, setLoading] = useState(true);
  const [viewLoading, setViewLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);
  const [listError, setListError] = useState("");
  const [viewError, setViewError] = useState("");
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [message, setMessage] = useState("");
  const [messageKind, setMessageKind] = useState<"success" | "error" | "warning">("success");

  useEffect(() => {
    if (!operationGuard.ready) return;
    const request = new AbortController();
    setLoading(true);
    setListError("");
    void Promise.all([
      api<InstanceDetail>(`/instances/${encodeURIComponent(instanceId)}`, {
        signal: request.signal,
      }),
      api<{ items: PhotoCurationView[] }>(
        `/instances/${encodeURIComponent(instanceId)}/review-photo-curations`,
        { signal: request.signal },
      ),
    ])
      .then(([detail, docs]) => {
        if (request.signal.aborted) return;
        if (detail.instance.id !== instanceId) throw new Error("活动资料与当前期次不匹配");
        setInstance(detail);
        if (
          !Array.isArray(docs.items) ||
          docs.items.some((item) => item.instance_id !== instanceId)
        ) {
          throw new Error("回顾列表与当前期次不匹配");
        }
        const choices: ReviewDocument[] = docs.items.map((item) => ({
          relation_id: item.relation_id,
          session_id: item.session_id,
          title: item.title,
        }));
        const remembered = rememberedRelation.current;
        if (remembered && !choices.some((item) => item.relation_id === remembered)) {
          try {
            if (readPendingPhotoCuration(instanceId, remembered, operationGuard.owner)) {
              choices.push({ relation_id: remembered, title: "待核对的旧资料" });
            }
          } catch {
            // An unavailable private record cannot add an option to the public relations list.
          }
        }
        const current = choices.find((item) => item.relation_id === remembered) || choices[0];
        rememberedRelation.current = current?.relation_id || "";
        setDocuments(choices);
        setRelationId(rememberedRelation.current);
      })
      .catch((reason: unknown) => {
        if (!request.signal.aborted) setListError(displayError(reason));
      })
      .finally(() => {
        if (!request.signal.aborted) setLoading(false);
      });
    return () => request.abort();
  }, [instanceId, refreshKey, operationGuard.ready, operationGuard.owner, api]);

  useEffect(() => {
    if (loading || listError) return;
    const url = new URL(window.location.href);
    if ((url.searchParams.get("relation_id") || "") === relationId) return;
    if (relationId) url.searchParams.set("relation_id", relationId);
    else url.searchParams.delete("relation_id");
    window.history.replaceState(null, "", url.pathname + url.search + url.hash);
  }, [loading, listError, relationId]);

  useEffect(() => {
    if (!operationGuard.ready || loading || listError) return;
    if (!relationId) {
      setView(null);
      setSelected([]);
      setCoverBlockID("");
      setPending(null);
      return;
    }
    const request = new AbortController();
    setView(null);
    setViewLoading(true);
    setViewError("");
    let restored: PendingPhotoCuration | null;
    try {
      restored = readPendingPhotoCuration(instanceId, relationId, operationGuard.owner);
      setPending(restored);
    } catch (reason) {
      setPending(null);
      setViewError(displayError(reason));
      setViewLoading(false);
      return;
    }
    void api<PhotoCurationView>(
      `/review-resources/${encodeURIComponent(relationId)}/photo-curation`,
      {
        signal: request.signal,
      },
    )
      .then((result) => {
        if (request.signal.aborted) return;
        if (
          result.relation_id !== relationId ||
          result.instance_id !== instanceId ||
          !Number.isSafeInteger(result.version) || result.version < 0 ||
          !Array.isArray(result.original_photos) ||
          !Array.isArray(result.ordered_block_ids)
        ) {
          throw new Error("照片版本与当前回顾不匹配");
        }
        setView(result);
        setSelected(
          restored?.expectedVersion === result.version
            ? restored.orderedBlockIDs
            : result.ordered_block_ids,
        );
        setCoverBlockID(
          restored?.expectedVersion === result.version && restored.coverBlockID !== undefined
            ? restored.coverBlockID
            : result.cover_block_id || "",
        );
      })
      .catch((reason: unknown) => {
        if (!request.signal.aborted) {
          setViewError(restored && reason instanceof ApiError && reason.status === 404
            ? "这份资料已下线，仍可核对原有保存操作。"
            : displayError(reason));
        }
      })
      .finally(() => {
        if (!request.signal.aborted) setViewLoading(false);
      });
    return () => request.abort();
  }, [instanceId, relationId, loading, listError, operationGuard.ready, operationGuard.owner, api]);

  function toggle(blockId: string) {
    if (pending || inFlight.current) return;
    setSelected((current) =>
      current.includes(blockId) ? current.filter((id) => id !== blockId) : [...current, blockId],
    );
    if (coverBlockID === blockId) setCoverBlockID("");
    setMessage("");
  }

  function clearRecovery(operation: PendingPhotoCuration, confirmed = false) {
    try {
      const recorded = readPendingPhotoCuration(instanceId, operation.relationId, operationGuard.owner);
      if (JSON.stringify(recorded) !== JSON.stringify(parsePendingPhotoCuration(operation, instanceId, operation.relationId))) {
        throw new Error("恢复记录已变化，请重新读取后核对。");
      }
      clearPendingPhotoCuration(instanceId, operation.relationId, operationGuard.owner);
      setPending(null);
      return true;
    } catch (reason) {
      setMessage(`${confirmed ? "保存已确认。" : ""}原操作记录尚未清理。${displayError(reason)}`);
      setMessageKind("warning");
      return false;
    }
  }

  async function save() {
    if (loading || listError || viewLoading || inFlight.current || !operationGuard.ready) return;
    const operation = pending ?? (view && {
      instanceId,
      relationId: view.relation_id,
      expectedVersion: view.version,
      orderedBlockIDs: [...selected],
      coverBlockID,
      operationKey: operationKey(),
    });
    if (!operation || operation.relationId !== relationId) return;
    try {
      const recorded = readPendingPhotoCuration(instanceId, relationId, operationGuard.owner);
      if (JSON.stringify(recorded) !== JSON.stringify(pending)) {
        throw new Error("检测到其他待核对操作，请刷新并核对原请求。");
      }
      savePendingPhotoCuration(operation, operationGuard.owner);
    } catch (reason) {
      setMessage(displayError(reason));
      setMessageKind("error");
      return;
    }
    inFlight.current = true;
    setPending(operation);
    setSaving(true);
    setMessage("");
    try {
      const receipt = await api<PhotoCurationReceipt>(
        `/review-resources/${encodeURIComponent(operation.relationId)}/photo-curation`,
        {
          method: "POST",
          headers: operationHeaders(operation.operationKey),
          body: JSON.stringify({
            expected_version: operation.expectedVersion,
            ordered_block_ids: operation.orderedBlockIDs,
            ...(operation.coverBlockID !== undefined
              ? { cover_block_id: operation.coverBlockID }
              : {}),
          }),
        },
      );
      if (
        receipt.relation_id !== operation.relationId ||
        receipt.version !== operation.expectedVersion + 1 ||
        !Array.isArray(receipt.ordered_block_ids) ||
        receipt.ordered_block_ids.join(",") !== operation.orderedBlockIDs.join(",") ||
        (operation.coverBlockID !== undefined &&
          (receipt.cover_block_id || "") !== operation.coverBlockID)
      ) {
        throw new Error("照片修订回执与当前资料不匹配，请刷新核对。");
      }
      if (!clearRecovery(operation, true)) return;
      if (view) {
        const latest = receipt.version >= view.version ? { ...view, ...receipt, cover_block_id: receipt.cover_block_id } : view;
        setView(latest);
        setSelected(latest.ordered_block_ids);
        setCoverBlockID(latest.cover_block_id || "");
      }
      setMessage(pending ? "原操作已确认，正在读取最新照片状态。" : "照片顺序和封面已保存。");
      setMessageKind("success");
      setRefreshKey((value) => value + 1);
    } catch (reason: unknown) {
      if (ownedDefinitiveFailure(reason) && !(reason instanceof ApiError && reason.status === 409)) {
        if (!clearRecovery(operation)) return;
        setMessage(displayError(reason));
        setMessageKind("error");
        if (!view) setRefreshKey((value) => value + 1);
      } else {
        setMessage(`${displayError(reason)}。请用原操作核对结果。`);
        setMessageKind("warning");
        if (reason instanceof ApiError && reason.status === 409) setRefreshKey((value) => value + 1);
      }
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  const pendingVersionChanged = Boolean(
    pending && view && pending.expectedVersion !== view.version,
  );
  const changed = Boolean(
    view &&
      (selected.join(",") !== view.ordered_block_ids.join(",") ||
        coverBlockID !== (view.cover_block_id || "")),
  );
  useEditorLeaveGuard({ dirty: changed, pending: Boolean(pending), busy: saving });
  function reload() {
    setMessage("");
    setRefreshKey((value) => value + 1);
  }
  function selectRelation(nextRelation: string) {
    rememberedRelation.current = nextRelation;
    setView(null);
    setViewError("");
    setPending(null);
    setMessage("");
    setRelationId(nextRelation);
  }
  async function confirm() {
    if (!confirmation || inFlight.current) return;
    setConfirmation(null);
    if (confirmation.kind === "refresh") reload();
    else if (confirmation.kind === "switch") selectRelation(confirmation.relationId);
    else if (confirmation.kind === "hide-all") await save();
    else if (pending && pending.relationId === relationId) {
      inFlight.current = true;
      setSaving(true);
      try {
        await operationGuard.check();
        if (clearRecovery(pending)) {
          setSelected(view?.ordered_block_ids || []);
          setCoverBlockID(view?.cover_block_id || "");
          reload();
        }
      } catch (reason) {
        setMessage(displayError(reason));
        setMessageKind("error");
      } finally {
        inFlight.current = false;
        setSaving(false);
      }
    }
  }
  const visiblePhotos =
    view?.original_photos
      .filter((photo) => selected.includes(photo.block_id))
      .sort((left, right) => selected.indexOf(left.block_id) - selected.indexOf(right.block_id)) ||
    [];
  const hiddenPhotos =
    view?.original_photos.filter((photo) => !selected.includes(photo.block_id)) || [];

  const editingLocked = Boolean(pending) || saving;
  const dialogTitle = confirmation?.kind === "hide-all"
    ? "隐藏全部照片"
    : confirmation?.kind === "clear" ? "清除原操作记录" : "确认离开当前编辑";
  const dialogDescription = confirmation?.kind === "hide-all"
    ? "保存后，这份回顾的照片会全部隐藏。文字和视频仍可查看。"
    : confirmation?.kind === "clear" ? "清除前请先核对公开回顾。此操作只清除当前浏览器的记录。"
      : pending ? "原操作保留在当前浏览器，返回这份资料可以继续核对。"
        : "这份资料的照片顺序或封面有未保存的修改。继续会放弃这些修改。";

  if (!operationGuard.ready) return <div className="page-content"><OwnedRecoveryStatus recovery={operationGuard} /></div>;
  return (
    <div className="page-content detail-page photo-curation-page">
      <ActivityListBackLink className="back-link" fallbackHref="/past-activities">
        <ArrowLeftIcon aria-hidden="true" /> 返回往期活动
      </ActivityListBackLink>
      <section className="panel">
        <div className="panel-head">
          <div>
            <h2>往期照片整理</h2>
            {instance && <p>{instance.instance.title}</p>}
          </div>
          <Button tag="button" type="button" variant="outline" icon={<RefreshIcon aria-hidden="true" />}
            disabled={loading || viewLoading || saving}
            onClick={() => {
              if (changed || pending) setConfirmation({ kind: "refresh" });
              else reload();
            }}>
            刷新
          </Button>
        </div>
        <div className="photo-curation-editor">
          {message && <div role={messageKind === "error" ? "alert" : "status"}><Alert theme={messageKind} message={message} /></div>}
          {listError && <div role="alert"><Alert theme="error" message={listError} /></div>}
          {loading ? (
            <div role="status"><Loading size="small" text="正在读取公开回顾…" /></div>
          ) : !listError && documents.length === 0 ? (
            <div className="photo-curation-empty">
              <p>这期尚无公开资料。</p>
              <ActivityListContextLink path={`/past-activities/${instanceId}/resources`} fallbackHref="/past-activities">
                整理并发布往期资料
              </ActivityListContextLink>
            </div>
          ) : !listError && documents.length > 0 && (
            <>
              <label className="photo-curation-selector">
                回顾资料
                <ActivitySelect label="回顾资料" value={relationId} disabled={saving}
                  options={documents.map((document, index) => ({
                    value: document.relation_id,
                    label: `${document.session_id ? "场次" : "整期"} · ${document.title || `回顾资料 ${index + 1}`}`,
                  }))}
                  onChange={(next) => {
                    if (inFlight.current) return;
                    if (changed || pending) setConfirmation({ kind: "switch", relationId: next });
                    else selectRelation(next);
                  }} />
              </label>
              {viewError && <div role="alert"><Alert theme="error" message={viewError} /></div>}
              {!viewLoading && pending?.relationId === relationId && (
                <div className="photo-curation-pending">
                  <Alert theme="warning" message={pendingVersionChanged
                    ? "已读取到较新的照片版本。请用原操作核对上次保存结果。"
                    : "上次保存仍待核对。重试会使用原照片顺序、封面和操作键。"} />
                  <div className="photo-curation-row-actions">
                    <Button tag="button" type="button" theme="primary" loading={saving} disabled={saving}
                      onClick={() => void save()}>
                      用原操作键重试
                    </Button>
                    <Button tag="button" type="button" variant="text" disabled={saving}
                      onClick={() => setConfirmation({ kind: "clear" })}>
                      已核对，清除操作键
                    </Button>
                  </div>
                </div>
              )}
              {viewLoading ? (
                <div role="status"><Loading size="small" text="正在读取照片…" /></div>
              ) : view && view.relation_id === relationId && (
                <>
                  {view.original_photos.length === 0 ? (
                    <div className="photo-curation-empty">
                      <p>这份资料没有可整理的照片。</p>
                      <ActivityListContextLink path={`/past-activities/${instanceId}/resources`} fallbackHref="/past-activities">
                        编辑往期资料
                      </ActivityListContextLink>
                    </div>
                  ) : (
                    <>
                      <div className="photo-curation-section-head">
                        <div>
                          <h3>公开照片（{visiblePhotos.length}）</h3>
                          <p>{coverBlockID ? "指定封面在回顾图集首位。" : "回顾图集自动用第一张可展示的照片作封面。"}往期精彩按公开顺序取前三张。</p>
                        </div>
                        {coverBlockID && <Button tag="button" type="button" variant="outline" disabled={editingLocked}
                          onClick={() => setCoverBlockID("")}>
                          使用自动封面
                        </Button>}
                      </div>
                      <div className="photo-curation-list">
                        {visiblePhotos.map((photo, index) => (
                          <div className="photo-curation-row" key={photo.block_id}>
                            <PhotoPreview photo={photo} label={`第 ${index + 1} 张活动照片`} />
                            <div className="photo-curation-label">
                              <strong>第 {index + 1} 张</strong>
                              {coverBlockID === photo.block_id && <Tag size="small" theme="primary" variant="light">指定封面</Tag>}
                              {photo.url && <a href={photo.url} target="_blank" rel="noreferrer">查看原图</a>}
                            </div>
                            <div className="photo-curation-row-actions">
                              <Button tag="button" type="button" variant="outline" disabled={editingLocked || coverBlockID === photo.block_id}
                                onClick={() => setCoverBlockID(photo.block_id)}>
                                {coverBlockID === photo.block_id ? "当前封面" : "设为封面"}
                              </Button>
                              <Button tag="button" type="button" variant="text" shape="square" aria-label="上移" title="上移"
                                icon={<ArrowUpIcon aria-hidden="true" />} disabled={editingLocked || index === 0}
                                onClick={() => setSelected((current) => move(current, photo.block_id, -1))} />
                              <Button tag="button" type="button" variant="text" shape="square" aria-label="下移" title="下移"
                                icon={<ArrowDownIcon aria-hidden="true" />} disabled={editingLocked || index === visiblePhotos.length - 1}
                                onClick={() => setSelected((current) => move(current, photo.block_id, 1))} />
                              <Button tag="button" type="button" variant="text" theme="danger" disabled={editingLocked}
                                icon={<BrowseOffIcon aria-hidden="true" />} onClick={() => toggle(photo.block_id)}>
                                隐藏
                              </Button>
                            </div>
                          </div>
                        ))}
                      </div>
                      {hiddenPhotos.length > 0 && (
                        <>
                          <h3>已隐藏（{hiddenPhotos.length}）</h3>
                          <div className="photo-curation-list">
                            {hiddenPhotos.map((photo) => (
                              <div className="photo-curation-row" key={photo.block_id}>
                                <PhotoPreview photo={photo} label="已隐藏活动照片" />
                                <div className="photo-curation-label">
                                  {photo.url ? <a href={photo.url} target="_blank" rel="noreferrer">查看原图</a> : <strong>文件照片</strong>}
                                </div>
                                <div className="photo-curation-row-actions">
                                  <Button tag="button" type="button" variant="outline" disabled={editingLocked}
                                    onClick={() => toggle(photo.block_id)}>
                                    恢复公开
                                  </Button>
                                </div>
                              </div>
                            ))}
                          </div>
                        </>
                      )}
                    </>
                  )}
                  {view.original_photos.length > 0 && !pending && (
                    <div className="photo-curation-submit">
                      <Button tag="button" type="button" theme="primary" loading={saving}
                        disabled={saving || !changed} onClick={() => {
                          if (selected.length === 0) setConfirmation({ kind: "hide-all" });
                          else void save();
                        }}>
                        保存照片与封面
                      </Button>
                    </div>
                  )}
                </>
              )}
            </>
          )}
        </div>
      </section>
      {confirmation && <AdminDialog title={dialogTitle} onClose={() => setConfirmation(null)}>
        <p>{dialogDescription}</p>
        <div className="admin-dialog-actions">
          <Button tag="button" type="button" variant="outline" onClick={() => setConfirmation(null)}>返回编辑</Button>
          <Button tag="button" type="button" theme={confirmation.kind === "hide-all" ? "danger" : "primary"}
            onClick={() => void confirm()}>确认继续</Button>
        </div>
      </AdminDialog>}
    </div>
  );
}

function PhotoPreview({ photo, label }: { photo: Photo; label: string }) {
  return photo.url
    ? <Image key={photo.url} className="photo-curation-thumb" src={photo.url} alt={label} fit="cover" />
    : <span className="photo-curation-thumb photo-curation-placeholder" role="img" aria-label={label}>
        <ImageIcon aria-hidden="true" />
      </span>;
}
