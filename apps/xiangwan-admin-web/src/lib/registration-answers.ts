import type { RegistrationAnswerDetailSet } from "./types";

export type AnswerTarget = {
  registrationId: string;
  instanceId: string;
  sessionId: string;
  name: string;
  phone?: string;
  title: string;
};

// A late read must not reveal answers after a dialog closes or an operator changes.
export async function readRegistrationAnswers(
  target: AnswerTarget,
  purpose: "activity_coordination" | "event_followup",
  signal: AbortSignal,
  readIdentity: () => Promise<{ owner: string; csrf: string }>,
  readAnswers: (path: string, signal: AbortSignal) => Promise<RegistrationAnswerDetailSet>,
): Promise<RegistrationAnswerDetailSet> {
  const assertActive = () => signal.throwIfAborted();
  assertActive();
  const before = await readIdentity();
  assertActive();
  const result = await readAnswers(
    `/registrations/${encodeURIComponent(target.registrationId)}/answers?purpose=${purpose}`,
    signal,
  );
  assertActive();
  const after = await readIdentity();
  assertActive();
  if (!before.owner || !before.csrf || before.owner !== after.owner || before.csrf !== after.csrf)
    throw new Error("登录状态已改变，请重新打开问卷。");
  if (
    result.registration_id !== target.registrationId ||
    result.instance_id !== target.instanceId ||
    result.session_id !== target.sessionId ||
    !Array.isArray(result.items) ||
    result.items.length > 100 ||
    result.items.some((item) => !Array.isArray(item.answer_values) || !Array.isArray(item.options))
  )
    throw new Error("问卷与当前报名记录不匹配，请刷新后重试。");
  return { ...result, items: [...result.items].sort((a, b) => a.sort_order - b.sort_order) };
}
