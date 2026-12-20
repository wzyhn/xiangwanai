"use client";
import { OwnedRecoveryStatus } from "@/components/owned-recovery-status";
import { useOwnedRecovery } from "@/components/use-owned-recovery";

import { BrowseIcon, BrowseOffIcon, AddIcon, RefreshIcon, EditIcon, DeleteIcon, TagIcon } from "tdesign-icons-react";
import { Button, Checkbox, Tag } from "tdesign-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { AdminDialog } from "@/components/admin-dialog";
import { ActivityEditorInput } from "@/components/activity-editor-input";
import { ActivitySelect } from "@/components/activity-select";
import { useEditorLeaveGuard, requestDiscardChanges } from "@/components/use-editor-leave-guard";
import { requestConfirmation } from "@/lib/required-reason-dialog";
import {
  readActivityTypes,
  updateActivityTypes,
  useActivityTypes,
} from "@/components/use-activity-types";
import {
  allPages,
  ownedDefinitiveFailure as definitiveFailure,
  displayError,
  operationHeaders,
  operationKey,
} from "@/lib/api";
import { isActivityTypeCode } from "@/lib/activity-types";
import type { ManagedActivityType, Series } from "@/lib/types";

const statusLabel: Record<Series["status"], string> = {
  draft: "草稿",
  active: "启用中",
  archived: "已归档",
};
type Draft = { title: string; homeVisible: boolean; activityType: string };
type PendingSeries = {
  id: string;
  operation: string;
  body: { title: string; home_visible: boolean; activity_type: string; expected_version?: number };
};
type PendingType = {
  code: string;
  operation: string;
  body: { name: string } | { expected_version: number };
};
const recoveryKey = "xiangwan-admin:series-write:v1",
  typeRecoveryKey = "xiangwan-admin:activity-type-write:v1";
const emptyDraft: Draft = { title: "", homeVisible: true, activityType: "" };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const fromSeries = (item: Series): Draft => ({
  title: item.title,
  homeVisible: item.home_visible,
  activityType: item.activity_type || "",
});
function readPendingSeries(raw: string | null): PendingSeries | null {
  try {
    const value = JSON.parse(raw || "null") as PendingSeries | null;
    if (
      !value ||
      !uuid.test(value.operation) ||
      (value.id !== "new" && !uuid.test(value.id)) ||
      !value.body ||
      typeof value.body.title !== "string" ||
      typeof value.body.home_visible !== "boolean" ||
      !isActivityTypeCode(value.body.activity_type) ||
      (value.id !== "new" &&
        (!Number.isSafeInteger(value.body.expected_version) ||
          (value.body.expected_version || 0) < 1))
    )
      return null;
    return value;
  } catch {
    return null;
  }
}
function readPendingType(raw: string | null): PendingType | null {
  try {
    const value = JSON.parse(raw || "null") as PendingType | null;
    if (
      !value ||
      !uuid.test(value.operation) ||
      !value.body ||
      (value.code === "new"
        ? !("name" in value.body) || typeof value.body.name !== "string"
        : !isActivityTypeCode(value.code) ||
          !("expected_version" in value.body) ||
          !Number.isSafeInteger(value.body.expected_version) ||
          value.body.expected_version < 1)
    )
      return null;
    return value;
  } catch {
    return null;
  }
}

export default function SeriesPage() {
  const recovery = useOwnedRecovery(recoveryKey);
  const typeRecovery = useOwnedRecovery(typeRecoveryKey);
  const inFlight = useRef(false);
  const types = useActivityTypes();
  const [series, setSeries] = useState<Series[]>([]);
  const [editorId, setEditorId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [pending, setPending] = useState<PendingSeries | null>(null);
  const [typePending, setTypePending] = useState<PendingType | null>(null);
  const [typeOpen, setTypeOpen] = useState(false),
    [typeName, setTypeName] = useState("");
  const [typeError, setTypeError] = useState("");
  const [loading, setLoading] = useState(true),
    [busy, setBusy] = useState(false);
  const [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const [savedId, setSavedId] = useState("");
  const [search, setSearch] = useState(""),
    [typeFilter, setTypeFilter] = useState("");
  const [filterNotice, setFilterNotice] = useState("");
  const source = series.find((item) => item.id === editorId);
  const needsTypeCatalogue = !source?.activity_type_locked;
  const dirty = Boolean(
    editorId && JSON.stringify(draft) !== JSON.stringify(source ? fromSeries(source) : emptyDraft),
  );
  const blocked = !recovery.ready || !typeRecovery.ready || busy || Boolean(pending || typePending);
  useEffect(() => {
    if (!typeFilter || types.loading || types.error || types.items.some(item => item.code === typeFilter)) return;
    setTypeFilter("");
    setFilterNotice("所选类型已不在目录中，已恢复显示全部类型。");
  }, [typeFilter, types.error, types.items, types.loading]);
  useEditorLeaveGuard({
    dirty: dirty || Boolean(typeName.trim()),
    pending: Boolean(pending || typePending),
    busy,
  });

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const result = await allPages<Series>("/series");
      setSeries(result.items);
    } catch (reason) {
      setError(displayError(reason));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    if (!recovery.ready || !typeRecovery.ready) {
      setPending(null);
      setTypePending(null);
      setEditorId(null);
      setLoading(false);
      return;
    }
    const seriesWrite = readPendingSeries(recovery.raw),
      typeWrite = readPendingType(typeRecovery.raw);
    if (recovery.raw && !seriesWrite) {
      recovery.block();
      return;
    }
    if (typeRecovery.raw && !typeWrite) {
      typeRecovery.block();
      return;
    }
    setPending(seriesWrite);
    setTypePending(typeWrite);
    if (seriesWrite) {
      setEditorId(seriesWrite.id);
      setDraft({
        title: seriesWrite.body.title,
        homeVisible: seriesWrite.body.home_visible,
        activityType: seriesWrite.body.activity_type,
      });
    }
    if (typeWrite) setTypeOpen(true);
    void load();
  }, [load, recovery, typeRecovery]);

  async function closeEditor() {
    if (busy || pending) return;
    if (dirty && !(await requestDiscardChanges())) return;
    setEditorId(null);
    setDraft(emptyDraft);
  }
  async function closeTypeEditor() {
    if (typeName.trim() && !(await requestDiscardChanges())) return;
    setTypeName("");
    setTypeOpen(false);
  }
  async function refresh() {
    if (blocked) return;
    if ((dirty || typeName.trim()) && !(await requestDiscardChanges("刷新会丢弃当前未保存的修改。")))
      return;
    setLoading(true);
    setError("");
    void types.reload().catch(() => {});
    try {
      const result = await allPages<Series>("/series");
      setSeries(result.items);
      setEditorId(null);
      setDraft(emptyDraft);
      setTypeName("");
    } catch (reason) {
      setError(displayError(reason));
    } finally {
      setLoading(false);
    }
  }
  function openEditor(id: string) {
    if (blocked) return;
    const item = series.find((item) => item.id === id);
    setDraft(item ? fromSeries(item) : emptyDraft);
    setEditorId(id);
    setError("");
  }
  async function writeSeries() {
    if (!recovery.ready || !typeRecovery.ready || inFlight.current || typePending || !editorId) return;
    if (
      !pending &&
      (!draft.title.trim() || [...draft.title.trim()].length > 200 || !draft.activityType)
    ) {
      setError("请填写系列名称并选择活动类型。");
      return;
    }
    if (!pending && editorId !== "new" && !source) {
      setError("系列暂未读取，请稍后重试。");
      return;
    }
    const request: PendingSeries = pending || {
      id: editorId,
      operation: operationKey(),
      body: {
        title: draft.title.trim(),
        home_visible: draft.homeVisible,
        activity_type: draft.activityType,
        ...(source ? { expected_version: source.version } : {}),
      },
    };
    const serialized = JSON.stringify(request);
    try {
      recovery.write(serialized);
    } catch {
      setError("浏览器无法保存恢复记录，请开启会话存储后重试。本次未提交。");
      return;
    }
    inFlight.current = true;
    setPending(request);
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const updated = await recovery.request<Series>(
        request.id === "new" ? "/series" : "/series/" + request.id,
        {
          method: request.id === "new" ? "POST" : "PATCH",
          headers: operationHeaders(request.operation),
          body: JSON.stringify(request.body),
        },
      );
      setSeries((current) => {
        const latest = current.find(item => item.id === updated.id);
        return latest && latest.version > updated.version ? current : [updated, ...current.filter(item => item.id !== updated.id)];
      });
      if (!recovery.clear(serialized)) {
        setError("系列已保存，原请求记录尚未清理。请继续核对原请求后再进行其他操作。");
        return;
      }
      setPending(null);
      setEditorId(null);
      setDraft(emptyDraft);
      setSavedId(updated.id);
      setNotice(`“${updated.title}”已保存，新一期将继承系列类型。`);
      void readActivityTypes(true).catch(() => {
        /* The Series receipt is already confirmed. */
      });
    } catch (reason) {
      if (definitiveFailure(reason)) {
        const cleared = recovery.clear(serialized);
        if (cleared) setPending(null);
        setError(displayError(reason) + (cleared
          ? "。修改仍保留，可取消编辑后刷新核对最新状态。"
          : "。原请求记录尚未清理，请继续核对原请求。"));
      } else setError("暂时无法确认保存结果。请点击“核对并重试”，系统会使用原请求。");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  async function writeType(code: string) {
    if (
      !recovery.ready ||
      !typeRecovery.ready ||
      inFlight.current ||
      pending ||
      (typePending && typePending.code !== code)
    )
      return;
    const item = types.items.find((item) => item.code === code);
    if (!typePending) {
      if (code === "new") {
        const name = typeName.trim();
        if (!name || [...name].length > 40) {
          setTypeError("请输入 1–40 个字的类型名称。");
          return;
        }
        if (
          types.items.some((item) => item.name.toLocaleLowerCase() === name.toLocaleLowerCase())
        ) {
          setTypeError("已有同名活动类型，请直接使用。");
          return;
        }
      } else {
        if (!item || item.reference_count > 0) return;
        if (!(await requestConfirmation({ title: "删除活动类型",
          description: `删除“${item.name}”后，该类型将从新系列的选项中移除。`, confirmLabel: "删除类型" })) || inFlight.current) return;
      }
    }
    const request: PendingType = typePending || {
      code,
      operation: operationKey(),
      body: code === "new" ? { name: typeName.trim() } : { expected_version: item!.version },
    };
    const serialized = JSON.stringify(request);
    try {
      typeRecovery.write(serialized);
    } catch {
      setTypeError("浏览器无法保存恢复记录，请开启会话存储后重试。本次未提交。");
      return;
    }
    inFlight.current = true;
    setTypePending(request);
    setBusy(true);
    setTypeError("");
    setNotice("");
    try {
      const updated = await typeRecovery.request<ManagedActivityType>(
        code === "new" ? "/activity-types" : "/activity-types/" + code,
        {
          method: code === "new" ? "POST" : "DELETE",
          headers: operationHeaders(request.operation),
          body: JSON.stringify(request.body),
        },
      );
      if (typePending) void readActivityTypes(true).catch(() => {});
      else updateActivityTypes(
          code === "new"
            ? [...types.items.filter((item) => item.code !== updated.code), updated]
            : types.items.filter((item) => item.code !== code),
        );
      if (!typeRecovery.clear(serialized)) {
        setTypeError("类型操作已完成，原请求记录尚未清理。请继续核对原请求后再进行其他操作。");
        return;
      }
      setTypePending(null);
      if (code === "new") setTypeName("");
      setSavedId("");
      setNotice(
        code === "new"
          ? `类型“${updated.name}”已新增，可用于创建系列。`
          : `类型“${updated.name}”已删除。`,
      );
    } catch (reason) {
      if (definitiveFailure(reason)) {
        const cleared = typeRecovery.clear(serialized);
        if (cleared) setTypePending(null);
        setTypeError(displayError(reason) + (cleared
          ? "。请刷新类型列表核对重名或最新引用情况。"
          : "。原请求记录尚未清理，请继续核对原请求。"));
      } else setTypeError("暂时无法确认结果，请核对并重试同一操作。");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  const filtered = series.filter(
    (item) =>
      (!typeFilter || item.activity_type === typeFilter) &&
      (!search.trim() ||
        item.title.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())),
  );
  const nameForType = (code?: string) =>
    code ? types.labels[code] || "类型名称暂未读取" : "待配置类型";
  const activityHref = (id: string) =>
    `/activities/new?series_id=${encodeURIComponent(id)}&return_to=${encodeURIComponent(`/activities?series_id=${id}`)}`;
  return (
    <div className="page-content series-workspace">
      <OwnedRecoveryStatus recovery={recovery} /><OwnedRecoveryStatus recovery={typeRecovery} />
      <section className="metric-grid compact">
        <article className="metric blue">
          <span>系列总数</span>
          <strong>{loading ? "—" : series.length}</strong>
          <small>长期活动栏目</small>
        </article>
        <article className="metric green">
          <span>允许首页展示</span>
          <strong>{loading ? "—" : series.filter((item) => item.home_visible).length}</strong>
          <small>展示还需有公开活动</small>
        </article>
        <article className="metric yellow">
          <span>已归档</span>
          <strong>
            {loading ? "—" : series.filter((item) => item.status === "archived").length}
          </strong>
          <small>历史栏目</small>
        </article>
      </section>
      {error && !editorId && (
        <div className="inline-message error" role="alert">
          {error}
        </div>
      )}
      {notice && (
        <div className="inline-message success" role="status">
          {notice} {savedId && <Link href={activityHref(savedId)}>创建活动</Link>}
        </div>
      )}
      {typePending && !typeOpen && (
        <Button tag="button" type="button" variant="outline" onClick={() => setTypeOpen(true)}>
          继续核对类型操作
        </Button>
      )}
      <section className="panel series-panel">
        <div className="panel-head">
          <div>
            <h2>活动系列</h2>
            <p>先设置系列类型，再创建每一期活动。</p>
          </div>
          <div className="series-toolbar">
            <Button tag="button" type="button"
              variant="outline"
              disabled={blocked}
              onClick={() => {
                setTypeError("");
                setTypeOpen(true);
              }}
            >
              <TagIcon /> 类型管理
            </Button>
            <Button tag="button" type="button"
              theme="primary"
              disabled={loading || blocked}
              onClick={() => openEditor("new")}
            >
              <AddIcon /> 新增系列
            </Button>
            <Button tag="button" type="button"
              variant="outline"
              onClick={() => void refresh()}
              disabled={loading || blocked}
            >
              <RefreshIcon /> 刷新
            </Button>
          </div>
        </div>
        <div className="series-filters">
          <label>
            查找系列
            <ActivityEditorInput
              type="search"
              label="查找系列"
              placeholder="输入系列名称"
              value={search}
              onChange={setSearch}
            />
          </label>
          <label>
            活动类型
            <ActivitySelect label="活动类型" value={typeFilter} filterable
              onChange={(next) => { setTypeFilter(next); setFilterNotice(""); }}
              options={[
                { value: "", label: "全部类型" },
                ...(typeFilter && !types.items.some(item => item.code === typeFilter)
                  ? [{ value: typeFilter, label: nameForType(typeFilter) }]
                  : []),
                ...types.items.map(item => ({ value: item.code, label: item.name })),
              ]} />
          </label>
          <span role="status">共 {filtered.length} 个系列</span>
        </div>
        {filterNotice && <p className="inline-message" role="status">{filterNotice}</p>}
        {types.error && (
          <div className="inline-message error" role="alert">
            类型读取失败：{types.error}{" "}
            <Button tag="button" type="button" variant="text" onClick={() => void types.reload().catch(() => {})}>
              重试读取类型
            </Button>
          </div>
        )}
        {loading ? (
          <p className="empty-cell">正在加载系列…</p>
        ) : filtered.length === 0 ? (
          <p className="empty-cell">
            {series.length
              ? "没有符合条件的系列，调整筛选后再试。"
              : "暂无系列，点击“新增系列”开始。"}
          </p>
        ) : (
          <div className="series-card-grid">
            {filtered.map((item) => (
              <article className="series-card" key={item.id} aria-label={item.title}>
                <div className="series-card-title">
                  <h3>{item.title}</h3>
                  <Tag variant="light" theme={item.status === "active" ? "success" : "default"}>{statusLabel[item.status]}</Tag>
                </div>
                <Tag className="series-type-chip" theme="primary" variant="light">{nameForType(item.activity_type)}</Tag>
                <dl className="series-card-facts">
                  <div>
                    <dt>已发布期次</dt>
                    <dd>{item.published_instances}</dd>
                  </div>
                  <div>
                    <dt>累计报名</dt>
                    <dd>{item.registration_count}</dd>
                  </div>
                </dl>
                <p className="series-visibility">
                  {item.home_visible ? <BrowseIcon /> : <BrowseOffIcon />}
                  {item.home_visible ? "允许首页展示" : "首页已隐藏"}
                  {item.activity_type_locked && <span>类型已固定</span>}
                </p>
                <div className="series-card-actions">
                  {item.status !== "archived" && item.activity_type && !blocked ? (
                    <Link className="primary-button" href={activityHref(item.id)}>
                      <AddIcon /> 新建一期
                    </Link>
                  ) : (
                    <Button tag="button" type="button" theme="primary" disabled>
                      {item.status === "archived" ? "已归档" : "请先配置类型"}
                    </Button>
                  )}
                  <Button tag="button" type="button"
                    variant="outline"
                    disabled={blocked}
                    onClick={() => openEditor(item.id)}
                  >
                    <EditIcon /> 编辑系列
                  </Button>
                  <Link className="secondary-button" href={`/activities?series_id=${item.id}`}>
                    查看活动
                  </Link>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>
      {editorId && (
        <AdminDialog
          title={editorId === "new" ? "新增活动系列" : "编辑活动系列"}
          onClose={closeEditor}
          busy={busy || Boolean(pending)}
        >
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void writeSeries();
            }}
          >
            <p className="series-editor-hint">
              活动类型在系列中配置，每一期自动继承。创建活动后类型固定。
            </p>
            {error && (
              <div className="inline-message error" role="alert">
                {error}
              </div>
            )}
            {pending && (
              <div className="inline-message" role="status">
                原请求待核对，当前内容已保留。重试会沿用同一请求。
              </div>
            )}
            <fieldset className="editor-fieldset" disabled={blocked}>
              <div className="field-grid">
                <label className="full">
                  系列名称 <span className="required-mark">*</span>
                  <ActivityEditorInput
                    autofocus
                    label="系列名称"
                    required
                    maxLength={200}
                    disabled={blocked}
                    value={draft.title}
                    onChange={(title) =>
                      setDraft((value) => ({ ...value, title }))
                    }
                  />
                </label>
                <label className="full">
                  活动类型 <span className="required-mark">*</span>
                  {source?.activity_type_locked ? (
                    <>
                      <Tag className="series-type-chip" theme="primary" variant="light">{nameForType(draft.activityType)}</Tag>
                      <small>该系列已有活动，类型已固定。</small>
                    </>
                  ) : (
                    <ActivitySelect
                      label="新系列活动类型"
                      required
                      filterable
                      value={draft.activityType}
                      disabled={blocked || types.loading || Boolean(types.error)}
                      onChange={(activityType) =>
                        setDraft((value) => ({ ...value, activityType }))
                      }
                      options={[
                        { value: "", label: "请选择类型" },
                        ...types.items.map(item => ({ value: item.code, label: item.name })),
                      ]}
                    />
                  )}
                </label>
                {types.error && needsTypeCatalogue && (
                  <div className="inline-message error" role="alert">
                    类型读取失败，请取消后重试读取类型。
                  </div>
                )}
                <div className="full">
                  <Checkbox
                    checked={draft.homeVisible}
                    disabled={blocked || source?.status === "archived"}
                    onChange={(homeVisible) =>
                      setDraft((value) => ({ ...value, homeVisible }))
                    }
                  >允许首页展示</Checkbox>
                </div>
              </div>
              <p className="series-editor-hint">开启后，仍需活动已发布且符合首页展示条件。</p>
            </fieldset>
            <div className="admin-dialog-actions">
              <Button tag="button"
                type="button"
                variant="outline"
                disabled={busy || Boolean(pending)}
                onClick={closeEditor}
              >
                取消
              </Button>
              <Button tag="button" type="submit"
                theme="primary"
                disabled={
                  busy ||
                  Boolean(typePending) ||
                  (!pending && needsTypeCatalogue && (types.loading || Boolean(types.error)))
                }
              >
                {busy
                  ? "保存中…"
                  : pending
                    ? "核对并重试"
                    : editorId === "new"
                      ? "创建系列"
                      : "保存修改"}
              </Button>
            </div>
          </form>
        </AdminDialog>
      )}
      {typeOpen && (
        <AdminDialog
          title="活动类型管理"
          onClose={closeTypeEditor}
          busy={busy || Boolean(typePending)}
        >
          <p className="series-editor-hint">
            这里的类型名称会逐项显示在小程序首页与往期活动分类中。
            “自定义活动”是一个预置类型；若需单独显示“城市共学”等名称，请先新增类型，再为系列选择该类型。
            名称不能重复，被系列、活动、优惠券或发券策略引用的类型不能删除。
          </p>
          {(typeError || types.error) && (
            <div className="inline-message error" role="alert">
              {typeError || types.error}
            </div>
          )}
          {typePending && (
            <div className="inline-message" role="status">
              操作结果尚未确认，请使用原请求核对。
              <Button tag="button" type="button"
                variant="outline"
                disabled={busy}
                onClick={() => void writeType(typePending.code)}
              >
                核对并重试
              </Button>
            </div>
          )}
          <form
            className="type-create-form"
            onSubmit={(event) => {
              event.preventDefault();
              void writeType("new");
            }}
          >
            <label>
              新增类型
              <ActivityEditorInput
                autofocus
                label="新增类型"
                maxLength={40}
                required
                value={
                  typePending?.code === "new" && "name" in typePending.body
                    ? typePending.body.name
                    : typeName
                }
                disabled={blocked || types.loading}
                placeholder="例如：城市共学"
                onChange={setTypeName}
              />
            </label>
            <Button tag="button" type="submit"
              theme="primary"
              disabled={blocked || types.loading || Boolean(types.error)}
            >
              <AddIcon /> 新增类型
            </Button>
          </form>
          <div className="type-list">
            {types.loading ? (
              <p>正在读取类型…</p>
            ) : (
              types.items.map((item) => (
                <div className="type-list-row" key={item.code}>
                  <div>
                    <strong>{item.name}</strong>
                    <small>
                      {item.series_count > 0
                        ? `${item.series_count} 个系列正在使用`
                        : item.reference_count > 0
                          ? "已有活动、优惠券或发券策略引用"
                          : "未使用，可删除"}
                    </small>
                  </div>
                  <Button tag="button" type="button"
                    variant="outline"
                    aria-label={`删除${item.name}`}
                    title={item.reference_count > 0 ? "使用中不能删除" : `删除${item.name}`}
                    disabled={blocked || item.reference_count > 0}
                    onClick={() => void writeType(item.code)}
                  >
                    <DeleteIcon /> 删除
                  </Button>
                </div>
              ))
            )}
          </div>
          <div className="admin-dialog-actions">
            <Button tag="button" type="button"
              variant="outline"
              disabled={blocked || types.loading}
              onClick={() => {
                void types
                  .reload()
                  .then(() => setTypeError(""))
                  .catch(() => {});
              }}
            >
              <RefreshIcon /> 刷新类型
            </Button>
            <Button tag="button" type="button"
              theme="primary"
              disabled={blocked}
              onClick={closeTypeEditor}
            >
              完成
            </Button>
          </div>
        </AdminDialog>
      )}
    </div>
  );
}
