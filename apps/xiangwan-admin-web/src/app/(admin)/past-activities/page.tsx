"use client";

import { TimeIcon, RefreshIcon } from "tdesign-icons-react";
import { Button, Tag } from "tdesign-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { AdminTDesignTable } from "@/components/admin-tdesign-table";
import { AdminFilters } from "@/components/admin-filters";
import { ActivityNameFilter } from "@/components/activity-name-filter";
import { ActivitySelect } from "@/components/activity-select";
import { useActivityTypes } from "@/components/use-activity-types";
import { allPages, displayError } from "@/lib/api";
import { activityEditorHref, pastListHref, pastListState } from "@/lib/activity-list-navigation";
import { formatShanghaiDateTime } from "@/lib/time";
import type { InstanceListItem } from "@/lib/types";

const reviewLabels: Record<string, string> = {
  not_started: "新资料未整理",
  draft: "新资料草稿",
  published: "新资料已发布",
  unpublished_changes: "新资料有待发布更新",
  unknown: "状态待核对",
};
const reviewTheme: Record<string, "success" | "warning"> = {
  published: "success",
  unpublished_changes: "warning",
};
const reviewActions: Record<string, string> = {
  not_started: "新增资料",
  draft: "继续编辑资料",
  published: "编辑资料",
  unpublished_changes: "编辑资料 / 更新发布",
  unknown: "查看资料",
};
function reviewStatus(item: InstanceListItem) {
  return item.review?.status || "unknown";
}

export default function PastActivitiesPage() {
  return (
    <Suspense
      fallback={
        <div className="page-content" role="status">
          正在加载往期活动…
        </div>
      }
    >
      <PastActivitiesList />
    </Suspense>
  );
}
function PastActivitiesList() {
  const params = useSearchParams();
  const state = pastListState(params);
  const { query = "", review = "", activityType = "", seriesId = "", page: requestedPage } = state;
  const [items, setItems] = useState<InstanceListItem[]>([]);
  const [loading, setLoading] = useState(true),
    [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const generation = useRef(0);
  const {
    items: types,
    labels: typeLabels,
    error: typeError,
    loading: typesLoading,
    reload: reloadTypes,
  } = useActivityTypes();
  useEffect(() => {
    const current = ++generation.current;
    setLoading(true);
    setError("");
    void allPages<InstanceListItem>("/instances")
      .then((page) => {
        if (current === generation.current)
          setItems(
            page.items.filter(
              (item) =>
                item.past_eligible || ["completed", "archived"].includes(item.instance.status),
            ),
          );
      })
      .catch((reason) => {
        if (current === generation.current) {
          setItems([]);
          setError(displayError(reason));
        }
      })
      .finally(() => {
        if (current === generation.current) setLoading(false);
      });
    return () => {
      generation.current += 1;
    };
  }, [revision]);
  const series = useMemo(
    () => [
      ...new Map(
        items.map((item) => [item.instance.series_id, item.series_title || "未命名系列"]),
      ).entries(),
    ],
    [items],
  );
  const filtered = items
    .filter(
      (item) =>
        (!seriesId || item.instance.series_id === seriesId) &&
        (!activityType || item.instance.activity_type === activityType) &&
        (!review || reviewStatus(item) === review) &&
        (!query ||
          `${item.instance.title} ${item.series_title}`
            .toLocaleLowerCase()
            .includes(query.toLocaleLowerCase())),
    )
    .sort(
      (a, b) =>
        Date.parse(b.review?.updated_at || b.instance.updated_at || "1970-01-01") -
          Date.parse(a.review?.updated_at || a.instance.updated_at || "1970-01-01") ||
        b.instance.id.localeCompare(a.instance.id),
    );
  const totalPages = Math.max(1, Math.ceil(filtered.length / 20)),
    page = Math.min(requestedPage, totalPages);
  const shown = filtered.slice((page - 1) * 20, page * 20);
  const groups = new Map<string, { title: string; items: InstanceListItem[] }>();
  for (const item of shown) {
    const group = groups.get(item.instance.series_id) || {
      title: item.series_title || "未命名系列",
      items: [],
    };
    group.items.push(item);
    groups.set(item.instance.series_id, group);
  }
  const listHref = pastListHref({ ...state, page });
  const changePage = (value: number) => {
    const current = pastListState(new URLSearchParams(window.location.search));
    if (pastListHref(current) !== pastListHref(state)) return;
    window.history.pushState(null, "", pastListHref({ ...current, page: value }));
  };
  const changeFilter = (change: Partial<typeof state>) =>
    window.history.replaceState(
      null,
      "",
      pastListHref({
        ...pastListState(new URLSearchParams(window.location.search)),
        ...change,
        page: 1,
      }),
    );
  const metric = (value: number) => (loading || error ? "—" : value);
  return (
    <div className="page-content past-activities-workspace">
      <section className="metric-grid compact">
        <article className="metric yellow">
          <span>往期系列</span>
          <strong>{metric(series.length)}</strong>
          <small>全部已结束活动的系列</small>
        </article>
        <article className="metric blue">
          <span>已结束期次</span>
          <strong>{metric(items.length)}</strong>
          <small>活动结束不等于资料已公开</small>
        </article>
        <article className="metric green">
          <span>新资料已发布</span>
          <strong>
            {metric(
              items.filter((item) =>
                ["published", "unpublished_changes"].includes(reviewStatus(item)),
              ).length,
            )}
          </strong>
          <small>按本页发布记录统计，历史回顾另行核对</small>
        </article>
      </section>
      <section className="panel">
        <div className="panel-head">
          <div>
            <h2>往期活动</h2>
            <p>按资料状态整理回顾，最近更新优先；每页 20 期。</p>
          </div>
          <Button tag="button" type="button"
            variant="outline"
            disabled={loading}
            onClick={() => setRevision((value) => value + 1)}
            icon={<RefreshIcon aria-hidden="true" />}
          >
            刷新
          </Button>
        </div>
        <AdminFilters
          summary={
            error
              ? "读取失败"
              : loading
                ? "正在读取往期活动"
                : `${filtered.length} 期往期活动${query || review || activityType || seriesId ? " · 已筛选" : " · 全部"}`
          }
        >
          <label>
            活动系列
            <ActivitySelect
              label="活动系列"
              value={seriesId}
              filterable
              options={[
                { value: "", label: "全部系列" },
                ...(seriesId && !series.some(([id]) => id === seriesId) ? [{ value: seriesId, label: "当前系列暂无往期" }] : []),
                ...series.map(([id, title]) => ({ value: id, label: title })),
              ]}
              onChange={(value) => changeFilter({ seriesId: value })}
            />
          </label>
          <ActivityNameFilter query={query} onChange={(value) => changeFilter({ query: value })} />
          <label>
            资料状态
            <ActivitySelect
              label="资料状态"
              value={review}
              options={[
                { value: "", label: "全部资料状态" },
                ...Object.entries(reviewLabels).map(([value, label]) => ({ value, label })),
              ]}
              onChange={(value) => changeFilter({ review: value })}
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
          {(query || review || activityType || seriesId) && (
            <Button tag="button" type="button"
              variant="outline"
              onClick={() => window.history.replaceState(null, "", "/past-activities")}
            >
              清除筛选
            </Button>
          )}
        </AdminFilters>
        {error && (
          <div className="inline-message error table-message" role="alert">
            往期活动加载失败：{error}。请刷新重试。
          </div>
        )}
        {loading ? (
          <div className="empty-cell">正在加载往期活动…</div>
        ) : error ? (
          <div className="empty-cell">暂时无法显示往期活动。</div>
        ) : !filtered.length ? (
          <div className="empty-cell">当前条件没有往期活动，可调整筛选。</div>
        ) : (
          [...groups.entries()].map(([id, group]) => (
            <div className="past-activity-group" key={id}>
              <div className="past-activity-group-head">
                <h3>{group.title}</h3>
                <span>本页 {group.items.length} 期</span>
              </div>
              <AdminTDesignTable<InstanceListItem>
                rowKey="instance.id"
                data={group.items}
                columns={[
                  { colKey: "title", title: "期次", cell: ({ row: item }) => (
                    <>
                      <span className="row-title">
                        <TimeIcon />
                        <b>{item.instance.title}</b>
                      </span>
                      <small>
                        {typeLabels[item.instance.activity_type || ""] || "活动类型待核对"}
                      </small>
                    </>
                  ) },
                  { colKey: "status", title: "活动状态", cell: ({ row: item }) => (
                    <Tag size="small" variant="light" theme={item.instance.status === "archived" ? "default" : "primary"}>
                      {item.instance.status === "archived" ? "已归档" : "已结束"}
                    </Tag>
                  ) },
                  { colKey: "review", title: "资料状态", cell: ({ row: item }) => (
                    <Tag size="small" variant="light" theme={reviewTheme[reviewStatus(item)] || "default"}>
                      {reviewLabels[reviewStatus(item)] || reviewLabels.unknown}
                    </Tag>
                  ) },
                  { colKey: "updated", title: "最近更新", cell: ({ row: item }) => (
                    formatShanghaiDateTime(
                      item.review?.updated_at || item.instance.updated_at || "",
                    )
                  ) },
                  { colKey: "actions", title: "操作", cell: ({ row: item }) => (
                    <div className="review-row-actions">
                      <Link
                        className="primary-button"
                        href={activityEditorHref(
                          `/past-activities/${item.instance.id}/resources`,
                          listHref,
                        )}
                      >
                        {reviewActions[reviewStatus(item)]}
                      </Link>
                      <details>
                        <summary>更多操作</summary>
                        <Link
                          className="table-link"
                          href={activityEditorHref(`/activities/${item.instance.id}`, listHref)}
                        >
                          维护活动
                        </Link>
                        <Link
                          className="table-link"
                          href={activityEditorHref(
                            `/past-activities/${item.instance.id}/photos`,
                            listHref,
                          )}
                        >
                          整理已发布照片
                        </Link>
                      </details>
                    </div>
                  ) },
                ]}
              />
            </div>
          ))
        )}
      </section>
      {!loading && !error && (
        <div className="pagination-row">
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
    </div>
  );
}
