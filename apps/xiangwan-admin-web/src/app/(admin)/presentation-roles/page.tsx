"use client";
import { ActivityEditorInput } from "@/components/activity-editor-input";
import { AdminDialog } from "@/components/admin-dialog";
import { OwnedRecoveryStatus } from "@/components/owned-recovery-status";

import { useEffect, useRef, useState } from "react";
import { AddIcon, DeleteIcon, EditIcon, RefreshIcon } from "tdesign-icons-react";
import { Alert, Button, Loading, Tag } from "tdesign-react";
import { displayError, operationKey, ownedDefinitiveFailure } from "@/lib/api";
import { useOwnedRecovery } from "@/components/use-owned-recovery";
import { usePresentationRoles, type PresentationRole } from "@/components/use-presentation-roles";

type Pending = {
  operation: string;
  action: "create" | "update" | "delete";
  code: string;
  name: string;
  active: boolean;
  expected_version: number;
};

type RoleEdit = {
  action: "rename" | "delete";
  item: PresentationRole;
};

function valid(value: unknown): value is Pending {
  if (!value || typeof value !== "object") return false;
  const p = value as Pending;
  return (
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(p.operation) &&
    ["create", "update", "delete"].includes(p.action) &&
    typeof p.name === "string" &&
    p.name.length <= 80 &&
    typeof p.active === "boolean" &&
    Number.isSafeInteger(p.expected_version) &&
    (p.action === "create"
      ? p.code === "" && p.expected_version === 0
      : /^(leader|host|speaker|invited_guest|partner|other|custom_[0-9a-f]{32})$/.test(p.code) &&
        p.expected_version >= 1)
  );
}

export default function PresentationRolesPage() {
  const roles = usePresentationRoles();
  const recovery = useOwnedRecovery("xiangwan-presentation-role-command-v1");
  const [pending, setPending] = useState<Pending | null>(null);
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [edit, setEdit] = useState<RoleEdit | null>(null);
  const [editedName, setEditedName] = useState("");
  const submitting = useRef(false);
  useEffect(() => {
    if (!recovery.ready) return;
    if (recovery.raw) {
      try {
        const p: unknown = JSON.parse(recovery.raw);
        if (!valid(p)) throw Error();
        setPending(p);
      } catch {
        recovery.block();
      }
    }
  }, [recovery]);
  async function save(request: Pending) {
    if (submitting.current || !recovery.ready) return;
    const raw = JSON.stringify(request);
    try {
      recovery.write(raw);
    } catch (reason) {
      setError(displayError(reason));
      return;
    }
    submitting.current = true;
    setPending(request);
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await recovery.request<PresentationRole>(
        "/presentation-roles" + (request.action === "create" ? "" : "/" + request.code),
        {
          method:
            request.action === "create" ? "POST" : request.action === "update" ? "PATCH" : "DELETE",
          headers: await recovery.headers(request.operation),
          body: JSON.stringify({
            name: request.action === "delete" ? "" : request.name,
            active: request.active,
            expected_version: request.expected_version,
          }),
        },
      );
      if (!recovery.clear(raw)) throw Error("已提交，请刷新核对原记录。");
      setPending(null);
      if (request.action === "create" && name.trim() === request.name) setName("");
      setEdit(null);
      setNotice(request.action === "delete" ? "身份已删除。" : "身份已保存。");
      await roles.reload();
    } catch (reason) {
      if (ownedDefinitiveFailure(reason) && recovery.clear(raw)) {
        setPending(null);
        setError(displayError(reason));
      } else {
        setEdit(null);
        setError("结果尚未确认，请使用原请求核对并重试。");
      }
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }
  function change(
    item: PresentationRole,
    action: "update" | "delete",
    newName = item.name,
    active = item.active,
  ) {
    void save({
      operation: operationKey(),
      action,
      code: item.code,
      name: action === "delete" ? "" : newName,
      active,
      expected_version: item.version,
    });
  }
  function openEdit(action: RoleEdit["action"], item: PresentationRole) {
    setEditedName(item.name);
    setError("");
    setEdit({ action, item });
  }

  const disabled = busy || !!pending || !recovery.ready || roles.loading;
  const validRename = editedName.trim() !== "" && editedName.trim() !== edit?.item.name;
  return (
    <>
      <div className="page-content managed-settings-page">
        <section className="panel">
          <h2>本场身份</h2>
          <OwnedRecoveryStatus recovery={recovery} />
          <p>维护活动人物的展示名称。停用后，新活动无法选用该身份。</p>
          {!edit && (error || roles.error) && (
            <div role="alert">
              <Alert theme="error" message={error || roles.error} />
            </div>
          )}
          {notice && (
            <div role="status">
              <Alert theme="success" message={notice} />
            </div>
          )}
          {pending && (
            <div style={{ display: "grid", gap: "var(--td-comp-margin-s)" }}>
              <Alert
                theme="warning"
                title="有一笔身份变更待核对"
                message={pending.name || pending.code}
              />
              <Button
                tag="button"
                type="button"
                theme="primary"
                variant="outline"
                disabled={busy || !recovery.ready}
                onClick={() => void save(pending)}
              >
                核对并重试原请求
              </Button>
            </div>
          )}
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (!disabled && name.trim())
                void save({
                  operation: operationKey(),
                  action: "create",
                  code: "",
                  name: name.trim(),
                  active: true,
                  expected_version: 0,
                });
            }}
          >
            <div>
              <label htmlFor="new-presentation-role">身份名称</label>
              <ActivityEditorInput
                id="new-presentation-role"
                value={name}
                disabled={disabled}
                maxLength={40}
                onChange={setName}
                placeholder="例如摄影师"
                required
              />
            </div>
            <Button
              tag="button"
              type="submit"
              theme="primary"
              icon={<AddIcon aria-hidden="true" />}
              disabled={disabled || !name.trim()}
            >
              新增身份
            </Button>
          </form>
          {roles.loading && <Loading size="small" text="正在加载身份目录" />}
          {!roles.loading && !roles.error && roles.items.length === 0 && <p>暂无可管理的身份。</p>}
          {roles.items.map((item) => (
            <article className="leader-edit-card" key={item.code}>
              <div className="panel-head">
                <div>
                  <b>{item.name}</b>
                  <p>
                    <Tag size="small" variant="light" theme={item.active ? "success" : "default"}>
                      {item.active ? "可选用" : "已停用"}
                    </Tag>{" "}
                    · 历史引用 {item.reference_count}
                  </p>
                </div>
                <div className="leader-edit-actions">
                  <Button
                    tag="button"
                    type="button"
                    variant="text"
                    icon={<EditIcon aria-hidden="true" />}
                    disabled={disabled}
                    onClick={() => openEdit("rename", item)}
                  >
                    改名
                  </Button>
                  <Button
                    tag="button"
                    type="button"
                    variant="outline"
                    disabled={disabled}
                    onClick={() => change(item, "update", item.name, !item.active)}
                  >
                    {item.active ? "停用" : "启用"}
                  </Button>
                  <Button
                    tag="button"
                    type="button"
                    variant="text"
                    theme="danger"
                    icon={<DeleteIcon aria-hidden="true" />}
                    disabled={disabled || item.reference_count > 0}
                    onClick={() => openEdit("delete", item)}
                  >
                    删除
                  </Button>
                </div>
              </div>
            </article>
          ))}
          <Button
            tag="button"
            type="button"
            variant="outline"
            icon={<RefreshIcon aria-hidden="true" />}
            disabled={busy || roles.loading}
            onClick={() => {
              setError("");
              void roles.reload();
            }}
          >
            刷新目录
          </Button>
        </section>
      </div>
      {edit && (
        <AdminDialog
          title={edit.action === "rename" ? "修改展示名称" : "删除身份"}
          placement="compact"
          busy={busy}
          onClose={() => setEdit(null)}
        >
          {error && (
            <div role="alert">
              <Alert theme="error" message={error} />
            </div>
          )}
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (busy || pending || !recovery.ready) return;
              if (edit.action === "delete") change(edit.item, "delete");
              else if (validRename) change(edit.item, "update", editedName.trim());
            }}
          >
            {edit.action === "rename" ? (
              <>
                <p>历史记录会保留原名称。</p>
                <label htmlFor="edited-presentation-role">展示名称</label>
                <ActivityEditorInput
                  id="edited-presentation-role"
                  value={editedName}
                  disabled={busy}
                  maxLength={40}
                  onChange={setEditedName}
                  required
                />
              </>
            ) : (
              <p>删除「{edit.item.name}」后，活动将无法再选用这个身份。</p>
            )}
            <div className="admin-dialog-actions">
              <Button
                tag="button"
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => setEdit(null)}
              >
                取消
              </Button>
              <Button
                tag="button"
                type="submit"
                theme={edit.action === "delete" ? "danger" : "primary"}
                loading={busy}
                disabled={
                  busy || !!pending || !recovery.ready || (edit.action === "rename" && !validRename)
                }
              >
                {edit.action === "delete" ? "确认删除" : "保存名称"}
              </Button>
            </div>
          </form>
        </AdminDialog>
      )}
    </>
  );
}
