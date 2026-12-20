"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Button, Empty, Loading } from "tdesign-react";
import { ActivitySelect } from "./activity-select";
import { AdminDialog } from "./admin-dialog";
import { api, displayError, readOperatorIdentity } from "@/lib/api";
import { questionnaireAnswerLabel } from "@/lib/questionnaire-answer";
import { readRegistrationAnswers, type AnswerTarget } from "@/lib/registration-answers";
import type { RegistrationAnswerDetailSet } from "@/lib/types";

type Purpose = "activity_coordination" | "event_followup";
type AnswerState =
  | { status: "loading" | "hidden" }
  | { status: "loaded"; value: RegistrationAnswerDetailSet }
  | { status: "error"; message: string };

const defaultPurpose: Purpose = "activity_coordination";
const purposes = [
  { value: defaultPurpose, label: "活动联络" },
  { value: "event_followup", label: "活动回访" },
];

export function RegistrationAnswerDrawer({
  target,
  onClose,
}: {
  target: AnswerTarget;
  onClose: () => void;
}) {
  const [purpose, setPurpose] = useState<Purpose>(defaultPurpose);
  const [state, setState] = useState<AnswerState>({ status: "loading" });
  const request = useRef<AbortController | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelRead = useCallback(() => {
    request.current?.abort();
    request.current = null;
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  }, []);
  const hide = useCallback(() => {
    cancelRead();
    setState({ status: "hidden" });
  }, [cancelRead]);
  const loadAnswers = useCallback((selectedPurpose: Purpose) => {
    cancelRead();
    if (document.visibilityState !== "visible") {
      setState({ status: "hidden" });
      return;
    }
    const pending = new AbortController();
    request.current = pending;
    setState({ status: "loading" });
    void readRegistrationAnswers(
      target,
      selectedPurpose,
      pending.signal,
      readOperatorIdentity,
      (path, signal) => api<RegistrationAnswerDetailSet>(path, { signal }),
    )
      .then((value) => {
        if (request.current !== pending) return;
        if (document.visibilityState !== "visible") {
          hide();
          return;
        }
        setState({ status: "loaded", value });
        timer.current = setTimeout(hide, 60_000);
      })
      .catch((reason) => {
        if (request.current === pending) setState({ status: "error", message: displayError(reason) });
      });
  }, [cancelRead, hide, target]);

  useEffect(() => {
    const backgrounded = () => {
      if (document.visibilityState !== "visible") hide();
    };
    document.addEventListener("visibilitychange", backgrounded);
    window.addEventListener("blur", hide);
    window.addEventListener("pagehide", hide);
    setPurpose(defaultPurpose);
    loadAnswers(defaultPurpose);
    return () => {
      cancelRead();
      document.removeEventListener("visibilitychange", backgrounded);
      window.removeEventListener("blur", hide);
      window.removeEventListener("pagehide", hide);
    };
  }, [cancelRead, hide, loadAnswers]);

  function close() {
    hide();
    onClose();
  }

  return (
    <AdminDialog title="问卷内容" placement="drawer" onClose={close}>
      <div className="answer-person">
        <strong>{target.name}</strong>
        {target.phone && <span>{target.phone}</span>}
        <p>{target.title}</p>
      </div>
      <label className="answer-purpose">
        查看用途
        <ActivitySelect
          label="查看用途"
          value={purpose}
          options={purposes}
          onChange={(next) => {
            if (next !== "activity_coordination" && next !== "event_followup") return;
            setPurpose(next);
            loadAnswers(next);
          }}
        />
      </label>
      <p className="field-help">答卷仅临时展示，1 分钟后或切出页面时自动收起。</p>
      {state.status === "loading" ? (
        <div role="status"><Loading size="small" text="正在读取问卷…" /></div>
      ) : state.status === "loaded" ? (
        state.value.items.length ? (
          <ol className="answer-question-list">
            {state.value.items.map((item, index) => (
              <li key={item.field_id}>
                <h3>
                  {index + 1}、{item.field_label}
                  {item.required && <span className="required-mark"> *</span>}
                </h3>
                <p>
                  {item.answer_values.length
                    ? item.answer_values
                        .map((value) => questionnaireAnswerLabel(value, item.options))
                        .join("、")
                    : "未填写"}
                </p>
              </li>
            ))}
          </ol>
        ) : (
          <Empty size="small" description="这笔报名没有问卷答卷。" />
        )
      ) : state.status === "error" ? (
        <div role="alert"><Alert theme="error" message={state.message} /></div>
      ) : (
        <p role="status">答卷已收起，可重新查看。</p>
      )}
      <div className="admin-dialog-actions">
        {state.status === "loaded" ? (
          <Button tag="button" type="button" variant="outline" onClick={hide}>
            收起答卷
          </Button>
        ) : (
          <Button
            tag="button"
            type="button"
            theme="primary"
            disabled={state.status === "loading"}
            onClick={() => loadAnswers(purpose)}
          >
            重新查看
          </Button>
        )}
        <Button tag="button" type="button" variant="outline" onClick={close}>
          关闭
        </Button>
      </div>
    </AdminDialog>
  );
}
