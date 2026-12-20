export class RecoveryOwnershipError extends Error {
  constructor() {
    super("恢复记录不属于当前账号或缺少身份信息，请使用原账号核对；原记录已保留，本页暂停写入。");
    this.name = "RecoveryOwnershipError";
  }
}

export type RecoveryStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function readOwnedRecoveryString(owner: string, key: string, storage: RecoveryStorage = window.sessionStorage): string | null {
  if (!owner) throw new RecoveryOwnershipError();
  const raw = storage.getItem(key);
  if (raw === null) return null;
  try {
    const value = JSON.parse(raw);
    if (!value || value.owner !== owner || typeof value.request !== "string") throw new RecoveryOwnershipError();
    JSON.parse(value.request);
    return value.request;
  } catch {
    // Unreadable or ownerless data is an unresolved operation, not a fresh draft.
    throw new RecoveryOwnershipError();
  }
}

export function writeOwnedRecoveryString(owner: string, key: string, request: string, storage: RecoveryStorage = window.sessionStorage): void {
  readOwnedRecoveryString(owner, key, storage);
  JSON.parse(request);
  const envelope = JSON.stringify({ owner, request });
  storage.setItem(key, envelope);
  if (storage.getItem(key) !== envelope) throw new Error("恢复记录未能保存，本次尚未提交，请检查浏览器会话存储。");
}

export function clearOwnedRecoveryString(owner: string, key: string, storage: RecoveryStorage = window.sessionStorage): void {
  readOwnedRecoveryString(owner, key, storage);
  storage.removeItem(key);
  if (storage.getItem(key) !== null) throw new Error("恢复记录尚未清理，请继续核对原操作。");
}

export function bindRecoveryOwner<Args extends unknown[], Result>(owner: string, fn: (owner: string, ...args: Args) => Result): (...args: Args) => Result {
  return (...args) => fn(owner, ...args);
}
