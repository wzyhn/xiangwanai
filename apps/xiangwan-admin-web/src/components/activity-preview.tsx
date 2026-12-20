"use client";
import { PreviousReviewPreview } from "./previous-review-selector";
import type { ReviewCandidate } from "@/lib/managed-review";
import { LeaderPreview } from "./leader-preview";
import type { InstanceLeader } from "@/lib/types";
import { ActivityDetailContent } from "./activity-detail-content";

import { useId, useRef, useState, type KeyboardEvent } from "react";
import { Button, Tag } from "tdesign-react";
import { BrowseIcon, ChevronLeftIcon, ChevronRightIcon, HeartIcon, MoreIcon, ShareIcon } from "tdesign-icons-react";
import { AdminDialog } from "./admin-dialog";
import { useActivityTypes } from "@/components/use-activity-types";
import { resolveActivityImageUrl } from "@/lib/images";
import { centsToYuan, yuanToCents } from "@/lib/money";
import { activityAreas } from "@/lib/session-basic";
import { formatShanghaiDateTime, shanghaiLocalToISOString } from "@/lib/time";
import type { ActivityType, InstanceDetailBlock } from "@/lib/types";

export type ActivityPreviewData = {
  instanceId?: string;
  seriesTitle: string;
  title: string;
  coverImageUrl: string;
  activityType?: ActivityType;
  startAt: string;
  endAt: string;
  priceYuan: string;
  deliveryMode: "offline" | "online";
  area: string;
  venueName: string;
  address: string;
  onlineMode: string;
  capacity?: string;
  groupMinimum?: string;
  registrationCount?: number;
};

function previewTime(value: string): string {
  const iso = shanghaiLocalToISOString(value) || value;
  if (!iso || !Number.isFinite(new Date(iso).getTime())) return "";
  return formatShanghaiDateTime(iso).replace(/\//g, "-").slice(0, 16);
}

export function ActivityPreview({
  data,
  blocks = [],
  tags = [],
  leaders = [],
  previousReview = null,
}: {
  data: ActivityPreviewData;
  blocks?: InstanceDetailBlock[];
  tags?: string[];
  leaders?: InstanceLeader[];
  previousReview?: ReviewCandidate | null;
}) {
  const { labels: activityTypeLabels } = useActivityTypes();
  const [view, setView] = useState<{ tab: "home" | "detail"; reviewID: string }>({
    tab: "home",
    reviewID: "",
  });
  const reviewID = previousReview?.instance_id || "";
  // A newly selected review opens its detail preview immediately. The operator
  // can still switch back to the home preview until another source is selected.
  if (view.reviewID !== reviewID) {
    setView({ tab: reviewID ? "detail" : view.tab, reviewID });
  }
  const tab = reviewID && view.reviewID !== reviewID ? "detail" : view.tab;
  const setTab = (tab: "home" | "detail") => setView({ tab, reviewID });
  const [fullscreen, setFullscreen] = useState(false);
  const [height, setHeight] = useState(0);
  const container = useRef<HTMLDivElement>(null);
  const prefix = useId();
  function navigatePreviewTabs(event: KeyboardEvent<HTMLElement>) {
    const next = event.key === "Home" ? "home" : event.key === "End" ? "detail"
      : event.key === "ArrowLeft" || event.key === "ArrowRight" ? (tab === "home" ? "detail" : "home")
        : null;
    if (!next) return;
    event.preventDefault();
    setTab(next);
    event.currentTarget.querySelector<HTMLElement>(`[data-preview-tab="${next}"]`)?.focus();
  }
  const start = previewTime(data.startAt),
    end = previewTime(data.endAt);
  const schedule = start
    ? `${start.slice(5)}${end ? ` — ${end.slice(0, 10) === start.slice(0, 10) ? end.slice(11) : end.slice(5)}` : ""}`
    : "活动时间待填写";
  const area = activityAreas.find(([code]) => code === data.area)?.[1] || "";
  const venue =
    data.deliveryMode === "online"
      ? data.onlineMode || "线上参与"
      : [area, data.venueName].filter(Boolean).join(" · ") || "活动地点待填写";
  const cents = yuanToCents(data.priceYuan);
  const price = cents === null ? "费用待填写" : `¥${centsToYuan(cents)}`;
  const [failedCover, setFailedCover] = useState("");
  const cover = data.coverImageUrl && failedCover !== data.coverImageUrl ? (
    <div
      className="activity-preview-cover"
      role="img"
      aria-label="活动封面预览"
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={resolveActivityImageUrl(data.coverImageUrl)} alt="活动封面" onError={() => setFailedCover(data.coverImageUrl)} /></div>
  ) : (
    <div className="activity-preview-cover-fallback">
      {data.coverImageUrl ? (
        <div role="status">封面暂时加载失败
          <Button type="button" variant="outline" size="small" onClick={() => setFailedCover("")}>
            重新加载封面预览
          </Button>
        </div>
      ) : "活动封面"}
    </div>
  );
  const tagList = (
    <div className="activity-preview-tags">
      <Tag theme="primary" size="small" variant="light">
        {data.activityType
          ? activityTypeLabels[data.activityType] || "活动"
          : data.deliveryMode === "online"
            ? "线上"
            : "线下"}
      </Tag>
      {tags.map((tag, index) => (
        <Tag key={`${tag}-${index}`} size="small" variant="light">{tag}</Tag>
      ))}
    </div>
  );
  const preview = (
    <section className="brand-preview-card activity-preview-card" aria-label="小程序草稿预览">
      <div className="preview-head">
        <b>小程序预览</b>
        <span>当前内容 · 实时同步</span>
      </div>
      <div className="activity-preview-tabs" role="tablist" aria-label="预览页面" onKeyDown={navigatePreviewTabs}>
        <Button
          size="small"
          variant={tab === "home" ? "base" : "outline"}
          type="button"
          role="tab"
          data-preview-tab="home"
          tabIndex={tab === "home" ? 0 : -1}
          aria-selected={tab === "home"}
          aria-controls={`${prefix}-activity-preview-home`}
          id={`${prefix}-preview-home-tab`}
          onClick={() => setTab("home")}
        >
          首页预览
        </Button>
        <Button
          size="small"
          variant={tab === "detail" ? "base" : "outline"}
          type="button"
          role="tab"
          data-preview-tab="detail"
          tabIndex={tab === "detail" ? 0 : -1}
          aria-selected={tab === "detail"}
          aria-controls={`${prefix}-activity-preview-detail`}
          id={`${prefix}-preview-detail-tab`}
          onClick={() => setTab("detail")}
        >
          活动详情预览
        </Button>
      </div>
      <div className="activity-preview-phone">
        {tab === "home" ? (
          <div
            id={`${prefix}-activity-preview-home`}
            role="tabpanel"
            aria-labelledby={`${prefix}-preview-home-tab`}
          >
            <div className="activity-preview-phone-head">享玩 AI</div>
            <div className="activity-home-preview">
              {cover}
              <div className="activity-preview-body">
                {data.seriesTitle && (
                  <div className="activity-preview-series">{data.seriesTitle}</div>
                )}
                {tagList}
                <h3>{data.title.trim() || "活动名称待填写"}</h3>
                <p>{schedule}</p>
                <p>{venue}</p>
                <div className="activity-preview-footer">
                  <b>{price}</b>
                  <span>查看详情 <ChevronRightIcon aria-hidden="true" /></span>
                </div>
              </div>
            </div>
          </div>
        ) : (
          <div
            id={`${prefix}-activity-preview-detail`}
            role="tabpanel"
            aria-labelledby={`${prefix}-preview-detail-tab`}
            className="activity-detail-preview"
          >
            <div className="activity-preview-phone-head activity-preview-phone-detail-head">
              <ChevronLeftIcon aria-hidden="true" />
              活动详情
              <MoreIcon aria-hidden="true" />
            </div>
            {tagList}
            <h3>{data.title.trim() || "活动名称待填写"}</h3>
            <div className="activity-preview-meta">
              <p>
                <small>时间</small>
                {schedule}
              </p>
              <p>
                <small>地点</small>
                {venue}
                {data.deliveryMode === "offline" && data.address && <em>{data.address}</em>}
              </p>
              <p>
                <small>报名情况</small>
                {data.registrationCount === undefined
                  ? `限额 ${data.capacity || "待填写"} 人`
                  : `已报名 ${data.registrationCount} 人 / 限额 ${data.capacity || "待填写"} 人`}
                {data.groupMinimum && <em>成团需 {data.groupMinimum} 人</em>}
              </p>
            </div>
            {blocks.length > 0 && <h4>活动详情</h4>}
            <div className="activity-preview-content">
              {blocks.length ? (
                <ActivityDetailContent blocks={blocks} headingLevel={5} />
              ) : null}
            </div>
            <LeaderPreview items={leaders} />
            <PreviousReviewPreview selected={previousReview} />
            <div className="activity-preview-action">
              <b>{price}</b>
              <span><HeartIcon aria-hidden="true" /> 想去</span>
              <span><ShareIcon aria-hidden="true" /> 邀请</span>
              <strong>立即报名</strong>
            </div>
          </div>
        )}
      </div>
      <p className="activity-preview-note">
        预览读取当前输入，不执行报名；保存及发布结果以服务器为准。
      </p>
    </section>
  );
  return (
    <>
      <Button
        type="button"
        variant="outline"
        className="activity-preview-open"
        icon={<BrowseIcon aria-hidden="true" />}
        onClick={() => {
          setHeight(container.current?.getBoundingClientRect().height || 0);
          setFullscreen(true);
        }}
      >
        全屏预览
      </Button>
      <div ref={container} style={fullscreen ? { height } : undefined}>
        {!fullscreen && preview}
      </div>
      {fullscreen && (
        <AdminDialog title="小程序实时预览" onClose={() => setFullscreen(false)}>
          {preview}
        </AdminDialog>
      )}
    </>
  );
}
