"use client";

import { AdminTDesignTable } from "@/components/admin-tdesign-table";
import { activityHomeVisibility } from "@/lib/activity-home-visibility";
import { AdminDialog } from "@/components/admin-dialog";
import { AdminFilters } from "@/components/admin-filters";
import { ActivityNameFilter } from "@/components/activity-name-filter";
import { ActivitySelect } from "@/components/activity-select";
import { useActivityTypes } from "@/components/use-activity-types";
import { DraftDeletionControl } from "@/components/draft-delete-button";

import { ArrowRightIcon, CalendarEditIcon, CircleFilledIcon, RefreshIcon } from "tdesign-icons-react";
import { Button, Tag } from "tdesign-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { allPages, displayError } from "@/lib/api";
import {
  activityEditorHref,
  activityListHref,
  activityListState,
} from "@/lib/activity-list-navigation";
import type { InstanceListItem, Series } from "@/lib/types";

const statusLabel: Record<string, string> = {
  draft: "草稿",
  pending_publish: "待发布",
  published: "已发布",
  completed: "已结束",
  cancelled: "已下架",
  archived: "已归档",
};

const statusTheme: Record<string, "primary" | "success" | "warning" | "danger"> = {
  pending_publish: "warning",
  published: "success",
  completed: "primary",
  cancelled: "danger",
};

export default function ActivitiesPage() {
  return (
    <Suspense
      fallback={
        <div className="page-content" role="status">
          正在加载活动…
        </div>
      }
    >
      <ActivitiesList />
    </Suspense>
  );
}

function ActivitiesList() {
  const params = useSearchParams();
  const state = activityListState(params);
  const {
    seriesId: selectedSeries,
    page: requestedPage,
    query = "",
    status = "",
    activityType = "",
  } = state;
  const {
    items: types,
    labels: typeLabels,
    error: typeError,
    loading: typesLoading,
    reload: reloadTypes,
  } = useActivityTypes();
  const [series, setSeries] = useState<Series[]>([]);
  const [seriesTotal, setSeriesTotal] = useState(0);
  const [instances, setInstances] = useState<InstanceListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [deleting, setDeleting] = useState<{ id: string; title: string; version: number } | null>(
    null,
  );
  const [deletionPending, setDeletionPending] = useState(false);
  const [refreshRevision, setRefreshRevision] = useState(0);
  const [dismissedSaved, setDismissedSaved] = useState("");
  const savedId = params.get("saved") || "";
  const savedItem =
    !loading && !error && savedId !== dismissedSaved
      ? instances.find((item) => item.instance.id === savedId && item.instance.status === "draft")
      : undefined;
  function dismissSavedNotice() {
    setDismissedSaved(savedId);
    const url = new URL(window.location.href);
    url.searchParams.delete("saved");
    window.history.replaceState(null, "", url.pathname + url.search);
  }
  const loadGeneration = useRef(0);

  useEffect(() => {
    async function load() {
      const generation = ++loadGeneration.current;
      setLoading(true);
      setError("");
      try {
        const suffix = selectedSeries ? `?series_id=${selectedSeries}` : "";
        const [seriesPage, instancePage] = await Promise.all([
          allPages<Series>("/series"),
          allPages<InstanceListItem>(`/instances${suffix}`),
        ]);
        if (generation !== loadGeneration.current) return;
        setSeries(seriesPage.items);
        setSeriesTotal(seriesPage.total);
        setInstances(instancePage.items);
      } catch (reason) {
        if (generation !== loadGeneration.current) return;
        setInstances([]);
        setSeries([]);
        setSeriesTotal(0);
        setError(displayError(reason));
      } finally {
        if (generation === loadGeneration.current) setLoading(false);
      }
    }
    void load();
    return () => {
      loadGeneration.current += 1;
    };
  }, [selectedSeries, refreshRevision]);

  const metrics = useMemo(
    () => ({
      published: instances.filter((item) => item.instance.status === "published").length,
      draft: instances.filter((item) => item.instance.status === "draft").length,
      sessions: instances.reduce((total, item) => total + item.session_count, 0),
    }),
    [instances],
  );
  const filtered = instances.filter(
    (item) =>
      (!query ||
        `${item.instance.title} ${item.series_title}`
          .toLocaleLowerCase()
          .includes(query.toLocaleLowerCase())) &&
      (!status || item.instance.status === status) &&
      (!activityType || item.instance.activity_type === activityType),
  );
  const totalPages = Math.max(1, Math.ceil(filtered.length / 20));
  const page = Math.min(requestedPage, totalPages);
  const shown = filtered.slice((page - 1) * 20, page * 20);
  const listHref = activityListHref({
    ...state,
    page: loading || error ? requestedPage : page,
  });
  const changePage = (value: number) => {
    const current = activityListState(new URLSearchParams(window.location.search));
    if (activityListHref(current) !== activityListHref(state)) return;
    window.history.pushState(null, "", activityListHref({ ...current, page: value }));
  };
  const changeFilter = (change: Partial<typeof state>) =>
    window.history.replaceState(
      null,
      "",
      activityListHref({
        ...activityListState(new URLSearchParams(window.location.search)),
        ...change,
        page: 1,
      }),
    );
  const metric = (value: number) => (loading || error ? "—" : value);

  return (
    <div className="page-content">
      <DraftDeletionControl
        candidate={deleting}
        onPendingChange={setDeletionPending}
        onCancel={() => setDeleting(null)}
        onDeleted={() => {
          setDeleting(null);
          setRefreshRevision((value) => value + 1);
        }}
      />
      <section className="metric-grid compact">
        <article className="metric yellow">
          <span>活动系列</span>
          <strong>{metric(seriesTotal)}</strong>
          <small>全部长期栏目</small>
        </article>
        <article className="metric blue">
          <span>已发布期次</span>
          <strong>{metric(metrics.published)}</strong>
          <small>当前系列筛选</small>
        </article>
        <article className="metric pink">
          <span>待完善草稿</span>
          <strong>{metric(metrics.draft)}</strong>
          <small>当前系列筛选</small>
        </article>
        <article className="metric green">
          <span>场次总数</span>
          <strong>{metric(metrics.sessions)}</strong>
          <small>当前系列筛选</small>
        </article>
      </section>

      <section className="panel">
        <div className="panel-head">
          <div>
            <h2>活动管理</h2>
            <p>按长期活动系列管理每一期内容与场次。</p>
          </div>
          <Link className="primary-button" href={activityEditorHref("/activities/new", listHref)}>
            <CalendarEditIcon /> 创建新一期
          </Link>
        </div>
        <nav className="activity-operator-shortcuts" aria-label="活动运营常用入口">
          <Link className="secondary-button" href="/questionnaire-templates">
            问卷库
          </Link>
          <Link className="secondary-button" href="/people">
            用户与本场身份
          </Link>
          <Link className="secondary-button" href="/registrations">
            报名管理
          </Link>
          <Link className="secondary-button" href="/checkin-live">
            现场签到
          </Link>
        </nav>
        <nav className="activity-workflow-tabs activity-status-tabs" aria-label="活动状态筛选">
          {[
            { value: "", label: "全部" },
            { value: "draft", label: "草稿" },
            { value: "published", label: "已发布" },
            { value: "completed", label: "已结束" },
            { value: "cancelled", label: "已下架" },
          ].map((item) => (
            <Button tag="button"
              key={item.value}
              type="button"
              theme={status === item.value ? "primary" : "default"}
              variant={status === item.value ? "base" : "outline"}
              aria-current={status === item.value ? "page" : undefined}
              onClick={() => changeFilter({ status: item.value })}
            >
              {item.label}
            </Button>
          ))}
        </nav>
        <p className="activity-status-hint">
          已发布活动是否开放报名，以各场次的报名时间为准。待发布和已归档可在状态筛选中查看。
        </p>
        <AdminFilters
          summary={
            error
              ? "读取失败"
              : loading
                ? "正在读取活动"
                : `${filtered.length} 期活动${query || status || activityType || selectedSeries ? " · 已筛选" : " · 全部"}`
          }
        >
          <label>
            活动系列
            <ActivitySelect
              label="活动系列"
              value={selectedSeries}
              filterable
              options={[
                { value: "", label: "全部系列" },
                ...(selectedSeries && !series.some((item) => item.id === selectedSeries) ? [{ value: selectedSeries, label: "当前系列暂不可用" }] : []),
                ...series.map((item) => ({ value: item.id, label: item.title })),
              ]}
              onChange={(value) => changeFilter({ seriesId: value })}
            />
          </label>
          <ActivityNameFilter query={query} onChange={(value) => changeFilter({ query: value })} />
          <label>
            活动状态
            <ActivitySelect
              label="活动状态"
              value={status}
              options={[
                { value: "", label: "全部状态" },
                ...Object.entries(statusLabel).map(([value, label]) => ({ value, label })),
              ]}
              onChange={(value) => changeFilter({ status: value })}
            />
          </label>
          <label>
            活动类型
            <ActivitySelect
              label="活动类型"
              value={activityType}
              filterable
              options={[
                { value: "", label: "全部类型" },
                ...(activityType && !types.some((type) => type.code === activityType)
                  ? [{ value: activityType, label: typeLabels[activityType] || "当前类型" }]
                  : []),
                ...types.map((type) => ({ value: type.code, label: type.name })),
              ]}
              onChange={(value) => changeFilter({ activityType: value })}
            />
          </label>
          {typeError && (
            <div role="alert" className="inline-message error">
              活动类型加载失败：{typeError}。
              <Button tag="button"
                type="button"
                variant="text" theme="primary"
                disabled={typesLoading}
                onClick={() => void reloadTypes().catch(() => {})}
              >
                重试加载类型
              </Button>
            </div>
          )}
          {(query || status || activityType || selectedSeries) && (
            <Button tag="button"
              variant="outline"
              type="button"
              onClick={() => window.history.replaceState(null, "", "/activities")}
            >
              清除筛选
            </Button>
          )}
          <Button tag="button" type="button"
            variant="outline"
            disabled={loading}
            onClick={() => setRefreshRevision((value) => value + 1)}
            icon={<RefreshIcon aria-hidden="true" />}
          >
            {loading ? "正在加载…" : "刷新"}
          </Button>
        </AdminFilters>
        {error && (
          <div className="inline-message error table-message" role="alert">
            活动加载失败：{error}。请刷新重试。
          </div>
        )}
        <AdminTDesignTable<InstanceListItem>
          rowKey="instance.id"
          data={loading || error ? [] : shown}
          empty={loading ? "正在加载活动…" : error ? "暂时无法显示活动列表。"
            : instances.length ? "没有匹配当前条件的活动，请调整筛选。"
            : selectedSeries ? "当前系列暂无活动期次，可清除筛选查看其他系列。" : "暂无活动期次，先创建第一期。"}
          columns={[
            { colKey: "title", title: "活动名称", cell: ({ row: item }) => (
              <span className="row-title">
                <CircleFilledIcon />
                <b>{item.instance.title}</b>
              </span>
            ) },
            { colKey: "series_title", title: "活动系列" },
            { colKey: "session_count", title: "场次" },
            { colKey: "publication_version", title: "发布次数", cell: ({ row: item }) => `${item.instance.publication_version} 次` },
            { colKey: "status", title: "状态", cell: ({ row: item }) => (
              <>
                <Tag size="small" variant="light" theme={statusTheme[item.instance.status] || "default"}>
                  {statusLabel[item.instance.status] || item.instance.status}
                </Tag>
                <small className="activity-home-status">
                  {activityHomeVisibility(
                    item.instance,
                    series.find((value) => value.id === item.instance.series_id),
                  )}
                </small>
              </>
            ) },
            { colKey: "actions", title: "操作", className: "activity-row-actions", cell: ({ row: item }) => (
              <>
                <Link
                  className="table-link"
                  href={activityEditorHref(`/activities/${item.instance.id}?mode=edit`, listHref)}
                >
                  编辑
                </Link>
                <Link
                  className="table-link"
                  href={activityEditorHref(
                    `/activities/${item.instance.id}?mode=preview`,
                    listHref,
                  )}
                >
                  {item.instance.status === "draft" ? "预览" : "查看"}
                </Link>
                {item.instance.status === "draft" && item.instance.publication_version === 0 && (
                  <Button tag="button"
                    type="button"
                    variant="text" theme="danger"
                    disabled={deletionPending}
                    onClick={() =>
                      setDeleting({
                        id: item.instance.id,
                        title: item.instance.title,
                        version: item.instance.version,
                      })
                    }
                  >
                    删除
                  </Button>
                )}
                <Link
                  className="table-link"
                  href={activityEditorHref(
                    `/activities/${item.instance.id}?mode=manage${["draft", "pending_publish"].includes(item.instance.status) ? "&intent=publish" : ""}`,
                    listHref,
                  )}
                >
                  {["draft", "pending_publish"].includes(item.instance.status)
                    ? "发布"
                    : "场次与发布"}{" "}
                  <ArrowRightIcon />
                </Link>
              </>
            ) },
          ]}
        />
      </section>
      {!loading && !error && (
        <div className="pagination-row activity-list-pagination">
          <span>
            共 {filtered.length} 期 · 第 {page} / {totalPages} 页
          </span>
          <div>
            <Button tag="button" type="button"
              variant="outline"
              disabled={page <= 1}
              onClick={() => changePage(page - 1)}
            >
              上一页
            </Button>
            <Button tag="button" type="button"
              variant="outline"
              disabled={page >= totalPages}
              onClick={() => changePage(page + 1)}
            >
              下一页
            </Button>
          </div>
        </div>
      )}
      {savedItem && (
        <AdminDialog title="草稿已保存" onClose={dismissSavedNotice}>
          <p role="status">「{savedItem.instance.title}」已保存到草稿列表，尚未发布到小程序。</p>
          <div className="admin-dialog-actions">
            <Button tag="button" type="button" variant="outline" onClick={dismissSavedNotice}>
              留在草稿列表
            </Button>
            <Link
              className="primary-button"
              href={activityEditorHref(
                `/activities/${savedId}?mode=manage&intent=publish`,
                listHref,
              )}
            >
              去发布
            </Link>
          </div>
        </AdminDialog>
      )}
    </div>
  );
}
