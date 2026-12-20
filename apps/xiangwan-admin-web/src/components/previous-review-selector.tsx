"use client";
import { ChevronRightIcon } from "tdesign-icons-react";
import { Button } from "tdesign-react";
import { ActivitySelect } from "./activity-select";
import { OwnedRecoveryStatus } from "@/components/owned-recovery-status";
import { useOwnedRecovery } from "@/components/use-owned-recovery";
import { useEditorLeaveGuard } from "./use-editor-leave-guard";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { pastListHref } from "@/lib/activity-list-navigation";
import {
  api,
  ownedDefinitiveFailure as definitiveFailure,
  displayError,
  operationHeaders,
  operationKey,
} from "@/lib/api";
import {
  parseManagedReviewRecovery,
  type ReviewCandidate,
  type ReviewRecovery,
  type ReviewSelection,
} from "@/lib/managed-review";
export function PreviousReviewPreview({ selected }: { selected: ReviewCandidate | null }) {
  if (!selected) return null;
  return (
    <section className="previous-review-preview">
      <h4>
        往期精彩 <span>{selected.title}</span>
      </h4>
      {selected.available && selected.images.length ? (
        <>
          <div
            className={`previous-review-images previous-review-images-${Math.min(selected.images.length, 3)}`}
          >
            {selected.images.slice(0, 3).map((url, i) => (
              <div
                key={i}
                role="img"
                aria-label={`往期照片 ${i + 1}`}
                style={{ backgroundImage: `url(${JSON.stringify(url)})` }}
              />
            ))}
          </div>
          <span>查看更多 <ChevronRightIcon aria-hidden="true" /></span>
        </>
      ) : (
        <p>
          暂无活动资料{" "}
          <Link href={`/past-activities/${selected.instance_id}/resources`}>去新增资料</Link>
        </p>
      )}
    </section>
  );
}
export function PreviousReviewSelector({
  seriesId,
  instanceId,
  selectedId,
  onChange,
  onPreview,
  onEditingChange,
  disabled = false,
}: {
  seriesId: string;
  instanceId?: string;
  selectedId?: string;
  onChange?: (id: string) => void;
  onPreview?: (item: ReviewCandidate | null) => void;
  onEditingChange?: (editing: boolean) => void;
  disabled?: boolean;
}) {
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const [revision, setRevision] = useState(0);
  const loadedIdentity = useRef("");
  const writeInFlight = useRef(false);
  const [items, setItems] = useState<ReviewCandidate[]>([]),
    [state, setState] = useState<ReviewSelection>({
      version: 0,
      selected_instance_id: null,
      selected: null,
    });
  const [choice, setChoice] = useState(""),
    [pending, setPending] = useState<ReviewRecovery | null>(null),
    [busy, setBusy] = useState(false),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(""),
    [message, setMessage] = useState("");
  useEffect(() => { onEditingChange?.(busy || !!pending || (!!instanceId && choice !== (state.selected_instance_id || ""))); }, [busy,pending,instanceId,choice,state.selected_instance_id,onEditingChange]);
  useEffect(() => () => { onEditingChange?.(false); }, [onEditingChange]);
  useEditorLeaveGuard({
    dirty: !!instanceId && choice !== (state.selected_instance_id || ""),
    pending: !!pending,
    busy,
  });
  const key = `xiangwan-review-selection:${instanceId || "new"}`,
    base = `/instances/${instanceId}/previous-review`;
  const recovery = useOwnedRecovery(key);
  useEffect(() => {
    if (!recovery.ready) {
      loadedIdentity.current = "";
      setPending(null);
      setItems([]);
      return;
    }
    const request = new AbortController();
    const identity = `${seriesId}:${instanceId || "new"}`;
    if (!seriesId) {
      setItems([]);
      setState({ version: 0, selected_instance_id: null, selected: null });
      setLoading(false);
      return () => request.abort();
    }
    setLoading(true);
    setError("");
    void Promise.all([
      api<{ items: ReviewCandidate[] }>(
        `/series/${seriesId}/review-candidates${instanceId ? `?instance_id=${instanceId}` : ""}`,
        { signal: request.signal },
      ),
      instanceId ? api<ReviewSelection>(base, { signal: request.signal }) : Promise.resolve(null),
    ])
      .then(([page, s]) => {
        if (request.signal.aborted) return;
        setItems(page.items || []);
        if (s) {
          setState(s);
          if (loadedIdentity.current !== identity) {
            setChoice(s.selected_instance_id || "");
            const raw = recovery.raw;
            if (raw) {
              const r = parseManagedReviewRecovery(JSON.parse(raw));
              if (!r || r.action !== "selection") {
                recovery.block();
                throw new Error("往期选择的未完成请求无法恢复");
              }
              setPending(r);
              setChoice(JSON.parse(r.body).selected_instance_id || "");
            }
          }
        }
        loadedIdentity.current = identity;
        setNeedsRefresh(false);
      })
      .catch((reason) => {
        if (!request.signal.aborted) {
          setError(displayError(reason));
          setNeedsRefresh(true);
        }
      })
      .finally(() => {
        if (!request.signal.aborted) setLoading(false);
      });
    return () => request.abort();
  }, [seriesId, instanceId, base, key, recovery, revision]);
  const value = instanceId ? choice : selectedId || "";
  const selected = useMemo(
    () =>
      items.find((i) => i.instance_id === value) ||
      (state.selected?.instance_id === value ? state.selected : null) ||
      (value
        ? {
            instance_id: value,
            title: "已选择的往期期次",
            completed_at: "",
            available: false,
            images: [],
          }
        : null),
    [items, value, state.selected],
  );
  useEffect(() => {
    onPreview?.(selected);
  }, [selected, onPreview]);
  async function save() {
    if (disabled || !recovery.ready || writeInFlight.current || loading || needsRefresh) return;
    let request = pending;
    if (!request) {
      request = {
        action: "selection",
        operation: operationKey(),
        body: JSON.stringify({
          expected_version: state.version,
          selected_instance_id: choice || null,
        }),
      };
      try {
        recovery.write(JSON.stringify(request));
      } catch {
        setError("无法保存重试记录，请启用会话存储");
        return;
      }
      setPending(request);
    }
    writeInFlight.current = true;
    setBusy(true);
    setError("");
    setMessage("");
    let confirmed = false;
    try {
      const saved = await recovery.request<ReviewSelection>(base, {
        method: "PUT",
        headers: operationHeaders(request.operation),
        body: request.body,
      });
      confirmed = true;
      // The PUT receipt is authoritative even if the follow-up read fails.
      // Commit its baseline now so saved content is not reported as unsaved.
      setState(saved);
      setChoice(saved.selected_instance_id || "");
      if (!recovery.clear(JSON.stringify(request))) {
        setError("操作结果已返回，但恢复记录尚未清理。请核对原操作并重试；当前输入已保留。");
        return;
      }
      setPending(null);
      const fresh = await recovery.request<ReviewSelection>(base);
      setState(fresh);
      setChoice(fresh.selected_instance_id || "");
      setMessage("往期精彩选择已保存");
    } catch (reason) {
      if (confirmed || definitiveFailure(reason)) {
        if (!confirmed && !recovery.clear(JSON.stringify(request))) {
          setError("操作结果已返回，但恢复记录尚未清理。请核对原操作并重试；当前输入已保留。");
          return;
        }
        setPending(null);
        setNeedsRefresh(true);
      }
      setError(
        confirmed ? "选择已保存，但最新状态读取失败，请读取最新版本后继续。" : displayError(reason),
      );
    } finally {
      writeInFlight.current = false;
      setBusy(false);
    }
  }
  async function refreshVersion() {
    if (busy || pending || loading) return;
    setMessage("刷新会保留当前选择；资料发布后，请在这里重新读取候选。");
    setRevision((value) => value + 1);
  }
  const locked = !recovery.ready || disabled || busy || loading || !!pending || needsRefresh;
  return (
    <div className="previous-review-selector">
      <OwnedRecoveryStatus recovery={recovery} />
      {error && (
        <p role="alert" className="inline-message error">
          {error}
        </p>
      )}
      {seriesId && !pending && (
        <Button
          tag="button"
          type="button"
          variant="outline"
          disabled={!recovery.ready || busy || disabled || loading}
          onClick={() => void refreshVersion()}
        >
          {loading ? "正在刷新往期活动…" : "刷新往期活动"}
        </Button>
      )}
      {message && <p role="status">{message}</p>}
      {!!instanceId && !pending && choice !== (state.selected_instance_id || "") && <Button tag="button" type="button" variant="text" disabled={busy || disabled} onClick={() => setChoice(state.selected_instance_id || "")}>取消选择修改</Button>}
      <p className="brand-hero-hint">
        先在“往期活动”整理并发布资料，再从同系列最近 3 期中选择。选中后自动带出前 3
        张公开图片，无需重复上传。
      </p>
      {loading ? (
        <p>正在加载往期活动…</p>
      ) : (
        <>
          {!seriesId ? (
            <p className="detail-block-empty">请先选择活动系列，再选择本系列的往期精彩。</p>
          ) : (
            <>
              <label>
                引用期次
                <ActivitySelect
                  label="往期精彩引用期次"
                  disabled={locked}
                  value={value}
                  onChange={(next) => {
                    if (instanceId) setChoice(next);
                    else onChange?.(next);
                  }}
                  options={[
                    { value: "", label: "不引用往期精彩" },
                    ...(selected && !items.some(i => i.instance_id === selected.instance_id)
                      ? [{ value: selected.instance_id, label: `${selected.title}（当前选择）` }]
                      : []),
                    ...items.map(i => ({ value: i.instance_id, label: i.title })),
                  ]}
                />
              </label>
              {!error && !items.length && !value && (
                <div className="detail-block-empty">
                  <p>本系列暂无可选的已发布往期资料。</p>
                  <Link className="table-link" href={pastListHref({ seriesId, page: 1 })}>
                    去新增资料
                  </Link>
                  <p>发布资料后返回，点击“刷新往期活动”即可选择。</p>
                </div>
              )}
              {!value && items.length > 0 && (
                <p className="brand-hero-hint">
                  请选择一期作为往期精彩；未选择时，小程序隐藏此模块。
                </p>
              )}
              {selected?.available && selected.images.length > 0 && (
                <p role="status">
                  已自动带出 {Math.min(selected.images.length, 3)} 张公开图片，详情预览已同步。
                </p>
              )}
              {selected?.available && !selected.images.length && (
                <p className="brand-hero-hint">
                  所选回顾已有公开资料，但没有公开图片。添加并发布图片后，往期精彩才会在小程序显示。
                </p>
              )}
              <PreviousReviewPreview selected={selected} />
              {selected?.available && selected.images.length > 0 && (
                <Link
                  className="table-link"
                  href={`/past-activities/${selected.instance_id}/resources`}
                >
                  查看 / 编辑所选期次资料
                </Link>
              )}
              {instanceId && (
                <Button
                  tag="button"
                  type="button"
                  theme="primary"
                  loading={busy}
                  disabled={
                    !recovery.ready ||
                    disabled ||
                    needsRefresh ||
                    busy ||
                    loading ||
                    (!pending && choice === (state.selected_instance_id || ""))
                  }
                  onClick={() => void save()}
                >
                  {pending ? "重试原选择请求" : "保存往期精彩"}
                </Button>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}
