"use client";
import { OwnedRecoveryStatus } from "@/components/owned-recovery-status";

import Link from "next/link";
import { Suspense, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Alert, Button, Checkbox, Image, Tag } from "tdesign-react";
import { EditIcon, ImageAddIcon, RefreshIcon } from "tdesign-icons-react";
import { ActivityEditorInput } from "@/components/activity-editor-input";
import { ActivitySelect } from "@/components/activity-select";
import { AdminDialog } from "@/components/admin-dialog";
import { AdminFilters } from "@/components/admin-filters";
import { AdminTDesignTable } from "@/components/admin-tdesign-table";
import { ConsumerUserSearch } from "@/components/consumer-user-search";
import { PrivateMediaUploader } from "@/components/private-media-uploader";
import { ReviewBlocksEditor, ReviewContentPreview } from "@/components/review-blocks-editor";
import { useOwnedRecovery } from "@/components/use-owned-recovery";
import { useEditorLeaveGuard } from "@/components/use-editor-leave-guard";
import {
  allPages,
  api,
  ApiError,
  displayError,
  operationHeaders,
  operationKey,
  ownedDefinitiveFailure,
} from "@/lib/api";
import { activityImageAccept, uploadActivityImage, validateActivityImage } from "@/lib/images";
import { validateReviewDraft, type ReviewBlock } from "@/lib/managed-review";
import type { InstanceDetail, InstanceListItem } from "@/lib/types";

type Draft = {
  instance_id: string;
  author_id: string;
  expected_target_version: number;
  kind: "image" | "video" | "link";
  cover_image_url: string;
  title: string;
  blocks: ReviewBlock[];
  sort_order: number;
};
type Work = Draft & {
  id: string;
  version: number;
  instance_title: string;
  author_name: string;
  status: "draft" | "published" | "offline" | "deleted";
  published_relation_id: string | null;
  has_unpublished_changes: boolean;
};
type Pending = {
  id: string;
  action: "save" | "publish" | "unpublish" | "delete" | "sort";
  operation: string;
  body: { expected_version: number; reason?: string; draft?: Draft; sort_order?: number };
};
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const kinds = { image: "图片", video: "视频", link: "链接" };
const statuses = { draft: "草稿", published: "已发布", offline: "已下架" };
const pageSize = 20;
const rowActions = {
  sort: { title: "修改展示排序", field: "展示排序", confirm: "保存排序" },
  unpublish: { title: "下架作品", field: "下架原因", confirm: "确认下架" },
  delete: { title: "删除作品", field: "删除原因", confirm: "确认删除" },
};
type RowAction = { work: Work; action: keyof typeof rowActions; value: string };
type ListRead = { items: Work[]; total: number; error: string };

function sortValue(raw: string): number | null {
  const value = raw.trim();
  if (!/^\d{1,5}$/.test(value)) return null;
  const order = Number(value);
  return order <= 10000 ? order : null;
}

function validReason(raw: string): boolean {
  const value = raw.trim();
  return value.length > 0 && [...value].length <= 500 && !/\p{Cc}/u.test(value);
}

const empty: Draft = {
  instance_id: "",
  author_id: "",
  expected_target_version: 0,
  kind: "image",
  cover_image_url: "",
  title: "",
  blocks: [],
  sort_order: 0,
};
function valid(value: unknown): value is Pending {
  if (!value || typeof value !== "object") return false;
  const p = value as Pending;
  if (
    !["save", "publish", "unpublish", "delete", "sort"].includes(p.action) ||
    !uuid.test(p.operation) ||
    (p.id !== "new" && !uuid.test(p.id)) ||
    (p.id === "new" && p.action !== "save") ||
    !p.body ||
    !Number.isSafeInteger(p.body.expected_version) ||
    (p.id === "new" ? p.body.expected_version !== 0 : p.body.expected_version < 1) ||
    JSON.stringify(p.body).length > 100000
  )
    return false;
  if (p.action === "save") {
    const d = p.body.draft;
    return (
      !!d &&
      uuid.test(d.instance_id) &&
      uuid.test(d.author_id) &&
      Number.isSafeInteger(d.expected_target_version) &&
      d.expected_target_version >= 1 &&
      Object.hasOwn(kinds, d.kind) &&
      typeof d.title === "string" &&
      typeof d.cover_image_url === "string" &&
      Array.isArray(d.blocks) &&
      !validateReviewDraft(d.title, d.blocks) &&
      Number.isSafeInteger(d.sort_order) &&
      d.sort_order >= 0 &&
      d.sort_order <= 10000
    );
  }
  return p.action === "sort"
    ? Number.isSafeInteger(p.body.sort_order) &&
        p.body.sort_order! >= 0 &&
        p.body.sort_order! <= 10000
    : typeof p.body.reason === "string" && validReason(p.body.reason);
}
function toDraft(w: Work): Draft {
  return {
    instance_id: w.instance_id,
    author_id: w.author_id,
    expected_target_version: w.expected_target_version,
    kind: w.kind,
    cover_image_url: w.cover_image_url,
    title: w.title,
    blocks: w.blocks,
    sort_order: w.sort_order,
  };
}

export default function WorksPage() {
  return (
    <Suspense fallback={<p>正在读取作品…</p>}>
      <WorksManager />
    </Suspense>
  );
}
function WorksManager() {
  const params = useSearchParams();
  const authorFilter = params.get("author_id") || "";
  const recovery = useOwnedRecovery("xiangwan-works-command-v1");
  const [instances, setInstances] = useState<InstanceListItem[]>([]);
  const [page, setPage] = useState(1);
  const [filter, setFilter] = useState({ instance: "", kind: "", status: "" });
  const [revision, setRevision] = useState(0);
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [editing, setEditing] = useState<Work | "new" | null>(null);
  const [draft, setDraft] = useState<Draft>(empty);
  const [draftSort, setDraftSort] = useState("0");
  const [rowAction, setRowAction] = useState<RowAction | null>(null);
  const [discardEditor, setDiscardEditor] = useState(false);
  const coverInput = useRef<HTMLInputElement>(null);
  const writing = useRef(false);
  const [author, setAuthor] = useState("");
  const [picking, setPicking] = useState(false);
  const [preview, setPreview] = useState(false);
  const [reviewed, setReviewed] = useState(false);
  const [reason, setReason] = useState("");
  const original = editing && editing !== "new" ? toDraft(editing) : empty;
  const dirty =
    !!editing &&
    (draftSort !== String(original.sort_order) ||
      JSON.stringify(draft) !== JSON.stringify(original));
  const disabled = busy || uploading || !!pending || !recovery.ready;
  const query = new URLSearchParams({ page: String(page), page_size: String(pageSize) });
  if (filter.instance) query.set("instance_id", filter.instance);
  if (filter.kind) query.set("kind", filter.kind);
  if (filter.status) query.set("status", filter.status);
  if (authorFilter) query.set("author_id", authorFilter);
  const listPath = "/works?" + query;
  const listKey = revision + ":" + listPath;
  const [list, setList] = useState<{ key: string; result: ListRead | null }>({
    key: listKey,
    result: null,
  });
  if (list.key !== listKey) setList({ key: listKey, result: null });
  const loaded = list.key === listKey ? list.result : null;
  const loading = loaded === null;
  const listActionsDisabled = disabled || loading || !!loaded?.error;
  useEditorLeaveGuard({ dirty, pending: !!pending, busy: busy || uploading });
  useEffect(() => {
    const request = new AbortController();
    void api<{ items: Work[]; total: number }>(listPath, { signal: request.signal })
      .then((value) => {
        if (request.signal.aborted) return;
        const last = Math.max(1, Math.ceil(value.total / pageSize));
        if (page > last) {
          setPage(last);
          return;
        }
        setList({ key: listKey, result: { items: value.items, total: value.total, error: "" } });
      })
      .catch((reason) => {
        if (!request.signal.aborted) {
          setList({ key: listKey, result: { items: [], total: 0, error: displayError(reason) } });
        }
      });
    return () => request.abort();
  }, [listKey, listPath, page]);
  useEffect(() => {
    let active = true;
    void allPages<InstanceListItem>("/instances")
      .then((result) => {
        if (active)
          setInstances(
            result.items.filter(
              (item) =>
                item.past_eligible || ["completed", "archived"].includes(item.instance.status),
            ),
          );
      })
      .catch((reason) => {
        if (active) setError(displayError(reason));
      });
    return () => {
      active = false;
    };
  }, []);
  useEffect(() => {
    if (!recovery.ready || !recovery.raw) return;
    try {
      const p: unknown = JSON.parse(recovery.raw);
      if (!valid(p)) throw Error();
      setPending(p);
    } catch {
      recovery.block();
    }
  }, [recovery]);
  async function open(id: string) {
    if (listActionsDisabled) return;
    setBusy(true);
    setError("");
    try {
      const w = await recovery.request<Work>("/works/" + id);
      setEditing(w);
      setDraft(toDraft(w));
      setDraftSort(String(w.sort_order));
      setPicking(false);
      setAuthor(w.author_name);
      setPreview(false);
      setReviewed(false);
      setReason("");
    } catch (reason) {
      setError(displayError(reason));
    } finally {
      setBusy(false);
    }
  }
  async function refreshEditorVersions() {
    if (disabled || !editing || !draft.instance_id) return;
    setBusy(true);
    setError("");
    try {
      const [fresh, target] = await Promise.all([
        editing === "new" ? Promise.resolve(null) : recovery.request<Work>("/works/" + editing.id),
        recovery.request<InstanceDetail>("/instances/" + draft.instance_id),
      ]);
      if (fresh) {
        setEditing(fresh);
        if (draftSort === String(original.sort_order)) setDraftSort(String(fresh.sort_order));
      }
      setDraft((current) => ({
        ...current,
        sort_order: fresh?.sort_order ?? current.sort_order,
        expected_target_version: target.instance.version,
      }));
      setPreview(false);
      setReviewed(false);
      setNotice("已读取最新版本并保留当前输入。请核对其他运营的改动后再保存，发布前重新预览。");
    } catch (reason) {
      setError(displayError(reason));
    } finally {
      setBusy(false);
    }
  }
  async function execute(p: Pending) {
    if (busy || uploading || !recovery.ready || writing.current) return;
    const raw = JSON.stringify(p);
    writing.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    let persisted = false;
    try {
      await recovery.check();
      recovery.write(raw);
      persisted = true;
      setPending(p);
      const path =
        p.id === "new"
          ? "/works"
          : `/works/${p.id}/${{ save: "draft", publish: "publications", unpublish: "unpublications", delete: "deletions", sort: "sort-order" }[p.action]}`;
      const result = await recovery.request<Work>(path, {
        method: p.action === "save" && p.id !== "new" ? "PUT" : "POST",
        headers: operationHeaders(p.operation),
        body: JSON.stringify(p.body),
      });
      const expectedID = p.id === "new" ? p.operation : p.id;
      const expectedStatus = {
        publish: "published",
        unpublish: "offline",
        delete: "deleted",
      } as const;
      if (
        !result ||
        result.id !== expectedID ||
        result.version !== p.body.expected_version + 1 ||
        (p.action === "sort" && result.sort_order !== p.body.sort_order) ||
        (p.action !== "save" && p.action !== "sort" && result.status !== expectedStatus[p.action])
      ) {
        throw new Error("作品回执与原请求不一致");
      }
      if (!recovery.clear(raw)) throw Error("恢复记录尚待核对");
      setPending(null);
      setRowAction(null);
      setRevision((n) => n + 1);
      if (p.action === "save") {
        setEditing(result);
        setDraft(toDraft(result));
        setDraftSort(String(result.sort_order));
        setAuthor(result.author_name);
        setNotice("作品草稿已保存，预览并确认发布后才会出现在小程序。");
      } else {
        setEditing(null);
        setDraft(empty);
        setNotice(
          p.action === "publish"
            ? "作品已发布到小程序优秀作品。"
            : p.action === "delete"
              ? "作品已移除，历史和审计保留。"
              : p.action === "sort"
                ? "展示排序已更新。"
                : "作品已下架。",
        );
      }
      setPreview(false);
      setReviewed(false);
    } catch (reason) {
      const versionChanged =
        reason instanceof ApiError &&
        reason.status === 409 &&
        (reason.data as { reason?: string } | null)?.reason === "work_version_conflict";
      if (!persisted) {
        setError(displayError(reason));
      } else if (
        (versionChanged || (!pending && ownedDefinitiveFailure(reason))) &&
        recovery.clear(raw)
      ) {
        setPending(null);
        if (versionChanged) {
          setRowAction(null);
          setRevision((n) => n + 1);
        }
        setError(displayError(reason));
      } else {
        setError("作品操作结果尚未确认，请核对并重试原请求。");
      }
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }
  function openRowAction(work: Work, action: RowAction["action"]) {
    if (listActionsDisabled) return;
    setError("");
    setRowAction({ work, action, value: action === "sort" ? String(work.sort_order) : "" });
  }

  function submitRowAction() {
    if (!rowAction || listActionsDisabled) return;
    const { work, action, value } = rowAction;
    const order = sortValue(value);
    if (action === "sort" ? order === null || order === work.sort_order : !validReason(value))
      return;
    void execute({
      id: work.id,
      action,
      operation: operationKey(),
      body:
        action === "sort" && order !== null
          ? { expected_version: work.version, sort_order: order }
          : { expected_version: work.version, reason: value.trim() },
    });
  }

  function closeEditor() {
    setEditing(null);
    setDraft(empty);
    setDraftSort("0");
    setPicking(false);
    setDiscardEditor(false);
    setError("");
  }

  async function cover(file: File) {
    const invalid = validateActivityImage(file);
    if (invalid) {
      setError(invalid);
      return;
    }
    setUploading(true);
    setError("");
    try {
      const identity = await recovery.check();
      const url = await uploadActivityImage(file, { "X-Xiangwan-CSRF-Token": identity.csrf });
      await recovery.check();
      setDraft((current) => ({ ...current, cover_image_url: url }));
      setPreview(false);
    } catch (reason) {
      setError(displayError(reason));
    } finally {
      setUploading(false);
    }
  }
  function save() {
    if (!editing) return;
    const order = sortValue(draftSort);
    if (order === null) {
      setError("请输入 0–10000 的展示排序整数");
      return;
    }
    const invalid = draft.title.trim()
      ? validateReviewDraft(draft.title, draft.blocks)
      : "请填写作品名称。";
    if (invalid || !draft.instance_id || !draft.author_id || !draft.cover_image_url) {
      setError(invalid || "请选择所属活动、创作者，并上传作品封面。");
      return;
    }
    void execute({
      id: editing === "new" ? "new" : editing.id,
      action: "save",
      operation: operationKey(),
      body: {
        expected_version: editing === "new" ? 0 : editing.version,
        draft: { ...draft, title: draft.title.trim(), sort_order: order },
      },
    });
  }
  const currentInstance = instances.find((item) => item.instance.id === draft.instance_id);
  const instanceOptions = instances.map(({ instance }) => ({
    value: instance.id,
    label: instance.title,
  }));
  const kindOptions = Object.entries(kinds).map(([value, label]) => ({ value, label }));
  const statusOptions = Object.entries(statuses).map(([value, label]) => ({ value, label }));
  const filterSummary =
    [
      filter.instance &&
        (instanceOptions.find(({ value }) => value === filter.instance)?.label || "所选活动"),
      kindOptions.find(({ value }) => value === filter.kind)?.label,
      statusOptions.find(({ value }) => value === filter.status)?.label,
    ]
      .filter(Boolean)
      .join(" · ") || "全部作品";
  const rowForm = rowAction && rowActions[rowAction.action];
  const order = rowAction?.action === "sort" ? sortValue(rowAction.value) : null;
  const invalidRowValue =
    rowAction && (rowAction.action === "sort" ? order === null : !validReason(rowAction.value));
  const sameOrder = rowAction?.action === "sort" && order === rowAction.work.sort_order;
  const operationError = error && (
    <div role="alert">
      <Alert theme={pending ? "warning" : "error"} message={error} />
    </div>
  );
  const retryOperation = pending && (
    <Button
      tag="button"
      type="button"
      variant="outline"
      loading={busy}
      disabled={busy || uploading || !recovery.ready}
      onClick={() => void execute(pending)}
    >
      核对并重试原请求
    </Button>
  );
  return (
    <div className="page-content">
      <OwnedRecoveryStatus recovery={recovery} />
      <section className="panel">
        <div className="panel-head">
          <div>
            <p>审核发布后，作品会出现在小程序的「优秀作品」。</p>
            {authorFilter && (
              <p>
                正在查看这位用户的作品。<Link href="/works">查看全部作品</Link>
              </p>
            )}
          </div>
          <Button
            tag="button"
            type="button"
            theme="primary"
            disabled={disabled}
            onClick={() => {
              setEditing("new");
              setDraft(empty);
              setDraftSort("0");
              setAuthor("");
              setPicking(false);
              setPreview(false);
              setReviewed(false);
              setReason("");
              setError("");
            }}
          >
            新增优秀作品
          </Button>
        </div>
        {!editing && !rowAction && operationError}
        {notice && (
          <div className="inline-message" role="status">
            {notice}
          </div>
        )}
        {pending && !editing && !rowAction && (
          <div className="inline-message warning">
            <p role="status">有一条作品操作待核对</p>
            {retryOperation}
          </div>
        )}
        <AdminFilters summary={filterSummary}>
          <div className="target-select">
            <span>活动</span>
            <ActivitySelect
              label="活动"
              value={filter.instance}
              filterable
              disabled={disabled}
              options={[{ value: "", label: "全部活动" }, ...instanceOptions]}
              onChange={(instance) => {
                setPage(1);
                setFilter({ ...filter, instance });
              }}
            />
          </div>
          <div className="target-select">
            <span>类型</span>
            <ActivitySelect
              label="类型"
              value={filter.kind}
              disabled={disabled}
              options={[{ value: "", label: "全部类型" }, ...kindOptions]}
              onChange={(kind) => {
                setPage(1);
                setFilter({ ...filter, kind });
              }}
            />
          </div>
          <div className="target-select">
            <span>状态</span>
            <ActivitySelect
              label="状态"
              value={filter.status}
              disabled={disabled}
              options={[{ value: "", label: "全部状态" }, ...statusOptions]}
              onChange={(status) => {
                setPage(1);
                setFilter({ ...filter, status });
              }}
            />
          </div>
        </AdminFilters>
        {loaded?.error && (
          <div role="alert">
            <Alert theme="error" message={loaded.error} />
          </div>
        )}
        <AdminTDesignTable<Work>
          rowKey="id"
          data={loaded?.items ?? []}
          empty={
            loading
              ? "正在读取作品…"
              : loaded.error
                ? "暂时无法显示此筛选的作品。"
                : "当前筛选下暂无作品。"
          }
          columns={[
            { colKey: "title", title: "作品" },
            {
              colKey: "author_name",
              title: "创作者 / 活动",
              cell: ({ row }) => (
                <>
                  {row.author_name}
                  <small>{row.instance_title}</small>
                </>
              ),
            },
            { colKey: "kind", title: "类型", cell: ({ row }) => kinds[row.kind] },
            {
              colKey: "sort_order",
              title: "排序",
              cell: ({ row }) => (
                <Button
                  tag="button"
                  type="button"
                  variant="text"
                  icon={<EditIcon aria-hidden="true" />}
                  aria-label={"修改展示排序 · " + row.title}
                  disabled={listActionsDisabled}
                  onClick={() => openRowAction(row, "sort")}
                >
                  {row.sort_order}
                </Button>
              ),
            },
            {
              colKey: "status",
              title: "状态",
              cell: ({ row }) => (
                <>
                  <Tag variant="light" theme={row.status === "published" ? "success" : "default"}>
                    {row.status === "deleted" ? "已删除" : statuses[row.status]}
                  </Tag>
                  {row.published_relation_id && row.has_unpublished_changes && (
                    <small>有未发布修改</small>
                  )}
                </>
              ),
            },
            {
              colKey: "actions",
              title: "操作",
              cell: ({ row }) => (
                <div className="review-row-actions">
                  <Button
                    tag="button"
                    type="button"
                    variant="text"
                    disabled={listActionsDisabled}
                    onClick={() => void open(row.id)}
                  >
                    编辑 / 预览
                  </Button>
                  {row.published_relation_id && (
                    <Button
                      tag="button"
                      type="button"
                      variant="text"
                      disabled={listActionsDisabled}
                      onClick={() => openRowAction(row, "unpublish")}
                    >
                      下架
                    </Button>
                  )}
                  <Button
                    tag="button"
                    type="button"
                    theme="danger"
                    variant="text"
                    disabled={listActionsDisabled}
                    onClick={() => openRowAction(row, "delete")}
                  >
                    删除
                  </Button>
                </div>
              ),
            },
          ]}
        />
        <div className="pagination-row">
          <div>
            <Button
              tag="button"
              type="button"
              variant="outline"
              disabled={page <= 1 || listActionsDisabled}
              onClick={() => setPage((n) => n - 1)}
            >
              上一页
            </Button>
            <Button
              tag="button"
              type="button"
              variant="outline"
              disabled={listActionsDisabled || page * pageSize >= (loaded?.total ?? 0)}
              onClick={() => setPage((n) => n + 1)}
            >
              下一页
            </Button>
          </div>
          <span aria-live="polite">
            {loaded && !loaded.error
              ? "共 " + loaded.total + " 件 · 第 " + page + " 页"
              : "第 " + page + " 页"}
          </span>
          <Button
            tag="button"
            type="button"
            variant="outline"
            icon={<RefreshIcon aria-hidden="true" />}
            disabled={loading || disabled}
            onClick={() => setRevision((n) => n + 1)}
          >
            刷新
          </Button>
        </div>
      </section>
      {rowAction && rowForm && (
        <AdminDialog
          title={rowForm.title}
          placement="compact"
          busy={busy || !!pending}
          onClose={() => {
            setRowAction(null);
            setError("");
          }}
        >
          <form
            onSubmit={(event) => {
              event.preventDefault();
              submitRowAction();
            }}
          >
            <p role="status" style={{ overflowWrap: "anywhere" }}>
              {rowAction.work.title}
            </p>
            <p>
              {rowAction.action === "sort"
                ? "填写 0–10000 的整数，数值越小越靠前。"
                : rowAction.action === "unpublish"
                  ? "下架会从小程序隐藏作品。后台仍可编辑并重新发布。"
                  : "删除后从后台列表和小程序移除，操作记录仍保留。"}
            </p>
            <ActivityEditorInput
              label={rowForm.field}
              autofocus
              value={rowAction.value}
              disabled={disabled}
              inputMode={rowAction.action === "sort" ? "numeric" : undefined}
              invalid={!!invalidRowValue && rowAction.value.length > 0}
              onChange={(value) => setRowAction({ ...rowAction, value })}
            />
            {rowAction.action !== "sort" && <p>请填写原因，最多 500 字。</p>}
            {operationError}
            <div className="admin-dialog-actions">
              <Button
                tag="button"
                type="button"
                variant="outline"
                disabled={busy || !!pending}
                onClick={() => {
                  setRowAction(null);
                  setError("");
                }}
              >
                取消
              </Button>
              {retryOperation || (
                <Button
                  tag="button"
                  type="submit"
                  theme={rowAction.action === "delete" ? "danger" : "primary"}
                  disabled={listActionsDisabled || !!invalidRowValue || sameOrder}
                >
                  {rowForm.confirm}
                </Button>
              )}
            </div>
          </form>
        </AdminDialog>
      )}
      {editing && (
        <AdminDialog
          title={
            discardEditor ? "放弃作品修改" : editing === "new" ? "新增优秀作品" : "编辑优秀作品"
          }
          busy={busy || uploading || !!pending}
          onClose={() =>
            discardEditor ? setDiscardEditor(false) : dirty ? setDiscardEditor(true) : closeEditor()
          }
        >
          {discardEditor && (
            <>
              <p>关闭后会丢失这次还没保存的输入。</p>
              <div className="admin-dialog-actions">
                <Button
                  tag="button"
                  type="button"
                  variant="outline"
                  onClick={() => setDiscardEditor(false)}
                >
                  继续编辑
                </Button>
                <Button tag="button" type="button" theme="danger" onClick={closeEditor}>
                  放弃修改
                </Button>
              </div>
            </>
          )}
          <div
            className="review-editor-body"
            style={discardEditor ? { display: "none" } : undefined}
          >
            <Button
              tag="button"
              type="button"
              variant="outline"
              disabled={disabled || !draft.instance_id}
              onClick={() => void refreshEditorVersions()}
            >
              核对最新版本并保留输入
            </Button>
            {notice && (
              <p className="inline-message" role="status">
                {notice}
              </p>
            )}
            {uploading && <p role="status">正在上传封面，请保持页面打开…</p>}
            {operationError}
            <div className="target-select">
              <span>所属活动</span>
              <ActivitySelect
                label="所属活动"
                value={draft.instance_id}
                filterable
                options={[{ value: "", label: "选择已结束活动" }, ...instanceOptions]}
                disabled={disabled || draft.blocks.some((block) => block.type === "file")}
                onChange={(id) => {
                  const instance = instances.find((item) => item.instance.id === id)?.instance;
                  setDraft((current) => ({
                    ...current,
                    instance_id: id,
                    expected_target_version: instance?.version || 0,
                  }));
                  setPreview(false);
                }}
              />
            </div>
            {draft.blocks.some((block) => block.type === "file") && (
              <p>原文件已绑定本场活动。更换所属活动前请移除原文件，并在新活动下重新上传审核。</p>
            )}
            {!currentInstance && draft.instance_id && (
              <p>所属活动已不在当前可选列表中，请刷新活动信息后核对。</p>
            )}
            <div className="target-select">
              <span>作品类型</span>
              <ActivitySelect
                label="作品类型"
                value={draft.kind}
                options={kindOptions}
                disabled={disabled}
                onChange={(kind) => {
                  if (!(kind in kinds)) return;
                  setDraft({ ...draft, kind: kind as Draft["kind"] });
                  setPreview(false);
                }}
              />
            </div>
            <label>
              作品名称
              <ActivityEditorInput
                label="作品名称"
                value={draft.title}
                maxLength={160}
                disabled={disabled}
                onChange={(title) => {
                  setDraft({ ...draft, title });
                  setPreview(false);
                }}
              />
            </label>
            <div>
              <b>创作者</b>
              <p>{author || "尚未选择已有用户"}</p>
              <Button
                tag="button"
                type="button"
                variant="outline"
                disabled={disabled}
                aria-expanded={picking}
                onClick={() => setPicking(!picking)}
              >
                {picking ? "收起用户选择" : "选择已有用户"}
              </Button>
              {picking && (
                <ConsumerUserSearch
                  onSelect={(user) => {
                    setDraft((current) => ({ ...current, author_id: user.id }));
                    setAuthor(user.nickname);
                    setPicking(false);
                    setPreview(false);
                  }}
                />
              )}
            </div>
            <div>
              <p>作品封面</p>
              <input
                ref={coverInput}
                type="file"
                hidden
                aria-label="选择作品封面文件"
                accept={activityImageAccept.join(",")}
                disabled={disabled}
                onChange={(event) => {
                  const file = event.currentTarget.files?.[0];
                  event.currentTarget.value = "";
                  if (file) void cover(file);
                }}
              />
              <Button
                tag="button"
                type="button"
                variant="outline"
                icon={<ImageAddIcon aria-hidden="true" />}
                disabled={disabled}
                onClick={() => coverInput.current?.click()}
              >
                {draft.cover_image_url ? "更换作品封面" : "添加作品封面"}
              </Button>
              {draft.cover_image_url && (
                <Image
                  className="review-image-thumb"
                  alt="作品封面预览"
                  fit="cover"
                  src={draft.cover_image_url}
                  style={{ width: "100%", aspectRatio: "4 / 3" }}
                />
              )}
            </div>
            <label>
              展示排序
              <ActivityEditorInput
                label="展示排序"
                inputMode="numeric"
                value={draftSort}
                disabled={disabled}
                invalid={sortValue(draftSort) === null}
                onChange={(value) => {
                  setDraftSort(value);
                  setError("");
                  setPreview(false);
                }}
              />
            </label>
            <ReviewBlocksEditor
              blocks={draft.blocks}
              disabled={disabled}
              onChange={(blocks) => {
                setDraft({ ...draft, blocks });
                setPreview(false);
              }}
              onError={setError}
              onBusy={setUploading}
              uploadImage={async (file) => {
                const identity = await recovery.check();
                const url = await uploadActivityImage(file, {
                  "X-Xiangwan-CSRF-Token": identity.csrf,
                });
                await recovery.check();
                return url;
              }}
            />
            {draft.instance_id && (
              <PrivateMediaUploader
                key={draft.instance_id}
                instanceId={draft.instance_id}
                disabled={disabled || draft.blocks.length >= 20}
                onBusy={setUploading}
                onAdd={(block) => {
                  setDraft((current) => ({ ...current, blocks: [...current.blocks, block] }));
                  setPreview(false);
                }}
              />
            )}
            {preview && editing !== "new" && (
              <section className="leader-edit-card">
                <h3>发布预览</h3>
                <ReviewContentPreview
                  instanceId={draft.instance_id}
                  title={draft.title}
                  blocks={draft.blocks}
                />
                <label>
                  发布审核说明
                  <ActivityEditorInput
                    label="发布审核说明"
                    value={reason}
                    maxLength={500}
                    disabled={disabled}
                    onChange={setReason}
                  />
                </label>
                <Checkbox checked={reviewed} disabled={disabled} onChange={setReviewed}>
                  我已核对内容安全、创作者授权及所属活动
                </Checkbox>
                <Button
                  tag="button"
                  type="button"
                  theme="primary"
                  disabled={disabled || dirty || !reviewed || !validReason(reason)}
                  onClick={() =>
                    void execute({
                      id: editing.id,
                      action: "publish",
                      operation: operationKey(),
                      body: { expected_version: editing.version, reason: reason.trim() },
                    })
                  }
                >
                  确认发布作品
                </Button>
              </section>
            )}
            <div className="admin-dialog-actions">
              {retryOperation || (
                <>
                  <Button
                    tag="button"
                    type="button"
                    theme="primary"
                    disabled={disabled}
                    onClick={save}
                  >
                    保存草稿
                  </Button>
                  <Button
                    tag="button"
                    type="button"
                    variant="outline"
                    disabled={disabled || dirty || editing === "new"}
                    onClick={() => {
                      setPreview(!preview);
                      setReviewed(false);
                    }}
                  >
                    预览并审核发布
                  </Button>
                </>
              )}
            </div>
          </div>
        </AdminDialog>
      )}
    </div>
  );
}
