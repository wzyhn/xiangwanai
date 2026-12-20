"use client";

import { useEffect, useState } from "react";
import { Button } from "tdesign-react";
import { AdminDialog } from "./admin-dialog";
import { ActivityEditorInput } from "./activity-editor-input";
import { ActivitySelect } from "./activity-select";
import { OperatorWriteStatus } from "./operator-write-status";
import { useOperatorWrite } from "./use-operator-write";
import { useActivityTypes } from "./use-activity-types";
import { requestDiscardChanges, useEditorLeaveGuard } from "./use-editor-leave-guard";
import type { Series } from "@/lib/types";

export function InlineSeriesCreator({
  disabled,
  onBeforeSubmit,
  onBlockedChange,
  onCreated,
}: {
  disabled: boolean;
  onBeforeSubmit: () => boolean | void;
  onBlockedChange: (blocked: boolean) => void;
  onCreated: (series: Series) => void;
}) {
  const write = useOperatorWrite("inline-series");
  const types = useActivityTypes();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [activityType, setActivityType] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    onBlockedChange(write.busy || !!write.pending);
  }, [write.busy, write.pending, onBlockedChange]);
  useEffect(() => {
    if (!write.pending) return;
    const body = JSON.parse(write.pending.body) as { title: string; activity_type: string };
    setTitle(body.title);
    setActivityType(body.activity_type);
    setOpen(true);
  }, [write.pending]);
  useEditorLeaveGuard({
    dirty: open && !!(title || activityType),
    pending: !!write.pending,
    busy: write.busy,
  });
  async function close() {
    if (write.busy) return;
    if (write.pending) {
      setOpen(false);
      return;
    }
    if ((title || activityType) && !(await requestDiscardChanges())) return;
    setOpen(false);
    setTitle("");
    setActivityType("");
    setError("");
  }
  async function create(retry = false) {
    if (disabled || write.busy || (!retry && write.blocked)) return;
    if (
      !retry &&
      (!title.trim() ||
        [...title.trim()].length > 200 ||
        !types.items.some((t) => t.code === activityType))
    ) {
      setError("请填写 1 至 200 字的系列名称，并选择活动类型。");
      return;
    }
    setError("");
    if (onBeforeSubmit() === false) return;
    const result = await write.execute<Series>(
      retry
        ? undefined
        : {
            kind: "series.create",
            label: `创建系列：${title.trim()}`,
            path: "/series",
            method: "POST",
            body: JSON.stringify({
              title: title.trim(),
              home_visible: true,
              activity_type: activityType,
            }),
          },
    );
    if (!result) return;
    setOpen(false);
    setTitle("");
    setActivityType("");
    onCreated(result);
  }
  return (
    <>
      <Button
        tag="button"
        type="button"
        variant="outline"
        disabled={disabled || write.blocked}
        onClick={() => setOpen(true)}
      >
        新建系列并选中
      </Button>
      {!open && (
        <OperatorWriteStatus
          {...write}
          onRetry={() => {
            setOpen(true);
          }}
        />
      )}
      {open && (
        <AdminDialog title="新建活动系列" onClose={close} busy={write.busy}>
          <p>创建后自动选中，当前活动草稿继续保留。活动类型随后由系列带出。</p>
          <OperatorWriteStatus {...write} onRetry={() => void create(true)} />
          {error && (
            <p className="inline-message error" role="alert">
              {error}
            </p>
          )}
          {types.error && (
            <p className="inline-message error">
              {types.error}{" "}
              <Button tag="button" type="button" variant="text"
                onClick={() => void types.reload().catch(() => {})}
              >
                重新读取类型
              </Button>
            </p>
          )}
          <fieldset className="editor-fieldset" disabled={disabled || write.blocked}>
            <div className="field-grid">
              <label className="full">
                系列名称
                <ActivityEditorInput
                  autofocus
                  label="系列名称"
                  value={title}
                  disabled={disabled || write.blocked}
                  onChange={setTitle}
                  onEnter={(_, e) => {
                    if (!e.nativeEvent.isComposing && e.keyCode !== 229) {
                      e.preventDefault();
                      void create();
                    }
                  }}
                  maxLength={200}
                  required
                />
              </label>
              <label className="full">
                活动类型
                <ActivitySelect
                  label="活动类型"
                  value={activityType}
                  onChange={setActivityType}
                  required
                  filterable
                  disabled={disabled || write.blocked || types.loading || !!types.error}
                  options={[
                    { value: "", label: "请选择活动类型" },
                    ...types.items.map(type => ({ value: type.code, label: type.name })),
                  ]}
                />
              </label>
            </div>
          </fieldset>
          <div className="admin-dialog-actions">
            <Button
              tag="button"
              type="button"
              variant="outline"
              disabled={write.busy}
              onClick={close}
            >
              取消
            </Button>
            <Button
              tag="button"
              type="button"
              theme="primary"
              disabled={disabled || write.blocked || types.loading || !!types.error}
              onClick={() => void create()}
            >
              创建并选中
            </Button>
          </div>
        </AdminDialog>
      )}
    </>
  );
}
