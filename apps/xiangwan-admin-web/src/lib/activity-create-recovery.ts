/**
 * Add fields introduced after the first version of the activity-create
 * recovery record. Recovery data is local browser state, so this migration
 * only fills fields that were absent; malformed values remain untouched and
 * are rejected by the page validator.
 */
export function normalizeActivityCreateForm(value: unknown): unknown {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return value;
  const record = value as Record<string, unknown>;
  const migrated = { ...record };
  if (migrated.questionnairePrivacyPurpose === undefined) {
    migrated.questionnairePrivacyPurpose = "用于本次活动报名与现场组织";
  }
  if (migrated.questionnairePrivacyPolicyVersion === undefined) {
    migrated.questionnairePrivacyPolicyVersion = "";
  }
  if (migrated.questionnaireFields === undefined) {
    migrated.questionnaireFields = [];
  }
  if (migrated.activitySummary === undefined) {
    migrated.activitySummary = "";
  }
  if (migrated.issueNo === undefined) {
    migrated.issueNo = "";
  }
  if (migrated.additionalSessions === undefined) {
    migrated.additionalSessions = [];
  }
  if (migrated.leaders === undefined) {
    migrated.leaders = [];
  }
  if (migrated.copySource === undefined) {
    migrated.copySource = null;
  }
  if(migrated.questionnaireEnabled===undefined)migrated.questionnaireEnabled=Array.isArray(migrated.questionnaireFields)&&migrated.questionnaireFields.length>0;
  if(migrated.questionnaireScope===undefined)migrated.questionnaireScope="instance";
  if(migrated.questionnaireUseSeries===undefined)migrated.questionnaireUseSeries=false;
  if(migrated.questionnaireSeriesVersion===undefined)migrated.questionnaireSeriesVersion=0;
  return migrated;
}

export type ActivityInstanceCheckpoint = {
  id: string;
  version: number;
};

export const activityCreateRecoveryKey = "xiangwan-admin:activity-create-recovery:v1";

export type ActivityCreateRequest = {
  kind: "series" | "instance" | "session";
  operation: string;
  path: string;
  body: string;
};

export type ActivityCreateStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export class ActivityCreateRecoveryError extends Error {
  readonly reason: "owner" | "legacy" | "invalid" | "storage" | "inactive";

  constructor(reason: ActivityCreateRecoveryError["reason"], message: string) {
    super(message);
    this.name = "ActivityCreateRecoveryError";
    this.reason = reason;
  }
}

export function parseActivityCreateRequest(value: unknown): ActivityCreateRequest | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (
    !["series", "instance", "session"].includes(String(v.kind)) ||
    typeof v.operation !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v.operation) ||
    typeof v.path !== "string" ||
    typeof v.body !== "string"
  ) return null;
  const id = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
  if (
    (v.kind === "series" && v.path !== "/series") ||
    (v.kind === "instance" && v.path !== "/instances" && !new RegExp(`^/instances/${id}/copies$`).test(v.path)) ||
    (v.kind === "session" && !new RegExp(`^/instances/${id}/sessions$`).test(v.path))
  ) return null;
  try {
    const body: unknown = JSON.parse(v.body);
    if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  } catch {
    return null;
  }
  return { kind: v.kind as ActivityCreateRequest["kind"], operation: v.operation, path: v.path, body: v.body };
}

/** Ownerless records cannot be attributed using the next login's identity. */
export function openActivityCreateRecovery<T>(
  storage: ActivityCreateStorage,
  owner: string,
  parse: (value: unknown) => T | null,
  storageKey = activityCreateRecoveryKey,
) {
  if (!owner) throw new ActivityCreateRecoveryError("owner", "请先核对登录账号，再恢复活动创建。");
  let raw: string | null;
  let value: T | null = null;
  try {
    raw = storage.getItem(storageKey);
    if (raw !== null) {
      let envelope: unknown;
      try {
        envelope = JSON.parse(raw);
      } catch {
        throw new ActivityCreateRecoveryError("invalid", "活动创建恢复记录无法读取；原记录已保留，请先核对原操作结果。");
      }
      if (!envelope || typeof envelope !== "object" || Array.isArray(envelope))
        throw new ActivityCreateRecoveryError("invalid", "活动创建恢复记录不完整；原记录已保留，请先核对原操作结果。");
      const record = envelope as Record<string, unknown>;
      if (record.version !== 2 || typeof record.owner !== "string" || !record.owner)
        throw new ActivityCreateRecoveryError("legacy", "旧活动创建恢复记录缺少账号信息，不能自动接续。原记录已保留，请先在活动管理核对原操作，再由原操作人处理恢复记录。");
      if (record.owner !== owner)
        throw new ActivityCreateRecoveryError("owner", "活动创建恢复记录属于另一个账号。请使用原账号核对；原记录已保留，本页暂停创建。");
      value = parse(record.request);
      if (!value)
        throw new ActivityCreateRecoveryError("invalid", "活动创建恢复记录不完整；原记录已保留，请先核对原操作结果。");
    }
  } catch (error) {
    if (error instanceof ActivityCreateRecoveryError) throw error;
    throw new ActivityCreateRecoveryError("storage", "无法读取活动创建恢复记录，请允许会话存储后核对原操作。本页未提交新请求。");
  }
  function current() {
    if (storage.getItem(storageKey) !== raw)
      throw new ActivityCreateRecoveryError("storage", "发现另一条活动创建恢复记录，已暂停提交，请刷新后先核对原操作。");
  }
  return {
    get value() { return value; },
    write(request: T) {
      try {
        current();
        const next = JSON.stringify({ version: 2, owner, request });
        storage.setItem(storageKey, next);
        if (storage.getItem(storageKey) !== next) throw new Error("read-back mismatch");
        raw = next;
        value = request;
      } catch (error) {
        if (error instanceof ActivityCreateRecoveryError) throw error;
        throw new ActivityCreateRecoveryError("storage", "无法保存并核对活动创建恢复记录，已暂停提交。请允许会话存储后重新核对。");
      }
    },
    clear() {
      try {
        current();
        storage.removeItem(storageKey);
        if (storage.getItem(storageKey) !== null) throw new Error("cleanup mismatch");
        raw = null;
        value = null;
      } catch (error) {
        if (error instanceof ActivityCreateRecoveryError) throw error;
        throw new ActivityCreateRecoveryError("storage", "操作已确认，但恢复记录尚未清理。请允许会话存储后重新核对，暂不重复创建。");
      }
    },
  };
}

/** Persist exact request bytes after checking the owner and before any effect. */
export async function submitActivityCreateRequest<T>({
  owner, request, readIdentity, persist, send, active,
}: {
  owner: string;
  request: ActivityCreateRequest;
  readIdentity: () => Promise<{ owner: string; csrf: string }>;
  persist: () => void;
  send: (request: ActivityCreateRequest, csrf: string) => Promise<T>;
  active: () => boolean;
}): Promise<T> {
  function check(identity: { owner: string; csrf: string }) {
    if (!active()) throw new ActivityCreateRecoveryError("inactive", "页面已改变，原活动创建请求仍保留，请重新核对。");
    if (!owner || owner !== identity.owner || !identity.csrf)
      throw new ActivityCreateRecoveryError("owner", "登录账号已改变，已收起当前输入。请使用原账号核对活动创建；原请求仍保留。");
  }
  const identity = await readIdentity();
  check(identity);
  persist();
  const result = await send(request, identity.csrf);
  check(await readIdentity());
  return result;
}

/**
 * Reconcile a create-flow checkpoint from the administrator detail response
 * after a version conflict. The GET /instances/:id contract wraps the
 * authoritative instance under `instance`; keeping this projection in a
 * pure helper prevents the recovery path from accidentally reading a flat
 * response and retrying the same stale fence forever.
 */
export function reconcileInstanceCheckpoint(
  detail: { instance?: { id?: string; version?: number } } | null | undefined,
  current: ActivityInstanceCheckpoint,
): ActivityInstanceCheckpoint | null {
  const latest = detail?.instance;
  const version = latest?.version;
  if (
    !latest ||
    typeof latest.id !== "string" ||
    !latest.id ||
    typeof version !== "number" ||
    !Number.isSafeInteger(version) ||
    version < 1
  ) {
    return null;
  }
  if (version === current.version) return null;
  return { id: latest.id, version };
}
