"use client";

import { useEffect, useState } from "react";
import { Button, Loading, Tag } from "tdesign-react";
import { api, displayError } from "@/lib/api";
import type { ReviewState } from "@/lib/managed-review";
import { ActivityListContextLink } from "./activity-list-back-link";

export function ActivityReviewMaterials({ instanceId }: { instanceId: string }) {
  const [state, setState] = useState<ReviewState | null>(null);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const request = new AbortController();
    setState(null);
    setError("");
    void api<ReviewState>(`/instances/${instanceId}/review-materials`, { signal: request.signal })
      .then((value) => {
        if (!request.signal.aborted) setState(value);
      })
      .catch((reason) => {
        if (!request.signal.aborted) setError(displayError(reason));
      });
    return () => request.abort();
  }, [instanceId, revision]);
  return (
    <section className="panel activity-materials-summary" aria-label="本期资料">
      <div className="panel-head">
        <div>
          <h2>本期资料</h2>
          <p>在往期活动中整理并单独发布。发布后，其他同系列活动可将本期选为“往期精彩”。</p>
        </div>
        {state && (
          <Tag variant="light" theme={state.published_relation_id && !state.has_unpublished_changes ? "success" : "default"}>
            {state.published_relation_id
              ? state.has_unpublished_changes
                ? "有待发布更新"
                : "已发布"
              : state.draft_relation_id
                ? "新资料草稿"
                : "新资料未整理"}
          </Tag>
        )}
      </div>
      <div className="review-editor-body">
        {!state?.published_relation_id && (
          <p>这里显示新资料的整理进度；历史已公开回顾仍保留，可进入资料页查看。</p>
        )}
        {error ? (
          <p role="alert" className="inline-message error">
            资料状态读取失败：{error}
            <Button
              tag="button"
              type="button"
              variant="outline"
              onClick={() => setRevision((value) => value + 1)}
            >
              重试读取资料状态
            </Button>
          </p>
        ) : !state ? (
          <div role="status"><Loading size="small" text="正在读取资料状态…" /></div>
        ) : null}
        <ActivityListContextLink
          className="secondary-button"
          path={`/past-activities/${instanceId}/resources`}
        >
          整理资料 / 查看回顾
        </ActivityListContextLink>
      </div>
    </section>
  );
}
