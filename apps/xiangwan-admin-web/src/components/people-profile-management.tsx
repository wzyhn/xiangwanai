"use client";

import {
  StopCircleIcon,
  CheckCircleIcon,
  EditIcon,
  RefreshIcon,
  SaveIcon,
  SecuredIcon,
  UserAddIcon,
  UsergroupIcon,
  CloseCircleIcon,
} from "tdesign-icons-react";
import { Button, Tag, Textarea } from "tdesign-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityEditorInput } from "@/components/activity-editor-input";
import { ActivitySelect } from "@/components/activity-select";
import { AdminDialog } from "@/components/admin-dialog";
import { AdminTDesignTable } from "@/components/admin-tdesign-table";
import { allPages, api, displayError } from "@/lib/api";
import type { AuthStatus, InstanceListItem, InstanceRole, Person } from "@/lib/types";
import { canReadAuditLog } from "@/lib/admin-permissions";
import { PeopleBindingControls } from "@/components/people-binding";
import { PeopleReasonDialog } from "@/components/people-reason-dialog";
import { useOperatorWrite } from "@/components/use-operator-write";
import { OperatorWriteStatus } from "@/components/operator-write-status";
import { useEditorLeaveGuard, discardEditingPrompt } from "@/components/use-editor-leave-guard";
import type { OperatorWrite } from "@/lib/operator-write-recovery";
import { formatShanghaiDateTime } from "@/lib/time";

const roleLabels: Record<InstanceRole["role_code"], string> = {
  host: "主理人",
  invited_guest: "特邀嘉宾",
  course_instructor: "课程讲师",
  event_speaker: "活动分享者",
};

const roleOptions = Object.entries(roleLabels).map(([value, label]) => ({ value, label }));

const statusLabels: Record<string, string> = {
  draft: "草稿",
  published: "已发布",
  archived: "已归档",
  pending: "待审核",
  approved: "已审核",
  rejected: "已退回",
};

type ProfileForm = {
  id: string;
  expectedVersion: number;
  displayName: string;
  headline: string;
  introduction: string;
};

const emptyProfileForm: ProfileForm = {
  id: "",
  expectedVersion: 0,
  displayName: "",
  headline: "",
  introduction: "",
};

export function PeopleProfileManagement() {
  const [people, setPeople] = useState<Person[]>([]);
  const [canManageBindings, setCanManageBindings] = useState(false);
  const [instances, setInstances] = useState<InstanceListItem[]>([]);
  const [roles, setRoles] = useState<InstanceRole[]>([]);
  const [instanceId, setInstanceId] = useState("");
  const [selectedPerson, setSelectedPerson] = useState("");
  const [roleCode, setRoleCode] = useState<InstanceRole["role_code"]>("host");
  const [reason, setReason] = useState("");
  const [loading, setLoading] = useState(true);
  const write = useOperatorWrite("people");
  const profileSaving = write.busy;
  const [roleToRevoke, setRoleToRevoke] = useState<InstanceRole | null>(null);
  const [profileToOpen, setProfileToOpen] = useState<ProfileForm | null>(null);
  const blocked = write.blocked || Boolean(roleToRevoke);
  const [profileBaseline, setProfileBaseline] = useState(emptyProfileForm);
  const [profileForm, setProfileForm] = useState<ProfileForm>(emptyProfileForm);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [rolesLoading, setRolesLoading] = useState(false);
  const [rolesError, setRolesError] = useState("");
  const listRequest = useRef<AbortController | null>(null);
  const rolesRequest = useRef<AbortController | null>(null);
  const profileEditor = useRef<HTMLElement>(null);
  const roleEditor = useRef<HTMLElement>(null);

  const profileDirty = JSON.stringify(profileForm) !== JSON.stringify(profileBaseline);
  useEditorLeaveGuard({
    dirty: profileDirty || !!reason.trim(),
    pending: !!write.pending,
    busy: write.busy || Boolean(roleToRevoke) || Boolean(profileToOpen),
  });
  useEffect(() => {
    const request = write.pending;
    if (!request) return;
    if (request.kind.startsWith("role.")) {
      setInstanceId(request.path.split("/")[2]);
      if (request.kind === "role.assign") {
        const body = JSON.parse(request.body);
        setSelectedPerson(body.people_profile_id);
        setRoleCode(body.role_code);
        setReason(body.grant_reason);
      }
      return;
    }
    if (!["profile.create", "profile.update"].includes(request.kind)) return;
    const body = JSON.parse(request.body);
    setProfileForm({
      id: request.kind === "profile.update" ? request.path.split("/")[2] : "",
      expectedVersion: body.expected_version || 0,
      displayName: body.display_name,
      headline: body.headline,
      introduction: body.introduction,
    });
  }, [write.pending]);

  const load = useCallback(async () => {
    listRequest.current?.abort();
    const request = new AbortController();
    listRequest.current = request;
    setLoading(true);
    setError("");
    try {
      const [personPage, instancePage, auth] = await Promise.all([
        allPages<Person>("/people", { signal: request.signal }),
        allPages<InstanceListItem>("/instances", { signal: request.signal }),
        api<AuthStatus>("/auth/status", { signal: request.signal }),
      ]);
      if (request.signal.aborted) return;
      setPeople(personPage.items);
      setCanManageBindings(canReadAuditLog(auth));
      setInstances(instancePage.items);
      setInstanceId((current) =>
        instancePage.items.some((item) => item.instance.id === current)
          ? current
          : instancePage.items[0]?.instance.id || "",
      );
    } catch (value) {
      if (request.signal.aborted) return;
      setPeople([]);
      setInstances([]);
      setCanManageBindings(false);
      setInstanceId("");
      setRoles([]);
      setError(displayError(value));
    } finally {
      if (!request.signal.aborted) setLoading(false);
    }
  }, []);

  const loadRoles = useCallback(async () => {
    rolesRequest.current?.abort();
    const request = new AbortController();
    rolesRequest.current = request;
    setRoles([]);
    setRolesError("");
    if (!instanceId) {
      setRolesLoading(false);
      return;
    }
    setRolesLoading(true);
    try {
      const result = await api<{ items: InstanceRole[] }>(`/instances/${instanceId}/roles`, {
        signal: request.signal,
      });
      if (result.items.some((role) => role.instance_id !== instanceId))
        throw new Error("角色列表与当前活动不一致");
      if (!request.signal.aborted) setRoles(result.items);
    } catch (value) {
      if (!request.signal.aborted) setRolesError(displayError(value));
    } finally {
      if (!request.signal.aborted) setRolesLoading(false);
    }
  }, [instanceId]);

  useEffect(() => {
    void load();
    return () => listRequest.current?.abort();
  }, [load]);
  useEffect(() => {
    void loadRoles();
    return () => rolesRequest.current?.abort();
  }, [loadRoles]);

  const selectedInstance = useMemo(
    () => instances.find((item) => item.instance.id === instanceId),
    [instances, instanceId],
  );
  const eligiblePeople = useMemo(
    () =>
      people.filter(
        (person) =>
          person.profile_status === "published" &&
          person.moderation_status === "approved" &&
          person.has_active_binding,
      ),
    [people],
  );

  async function finishWrite(value: Person | InstanceRole, kind: OperatorWrite["kind"]) {
    if (kind.startsWith("profile.")) {
      const person = value as Person;
      setPeople((current) =>
        current.some((item) => item.id === person.id)
          ? current.map((item) => (item.id === person.id ? person : item))
          : [person, ...current],
      );
      if (kind !== "profile.review") {
        setProfileForm(emptyProfileForm);
        setProfileBaseline(emptyProfileForm);
      }
      setNotice(
        kind === "profile.review"
          ? "审核结果已确认。"
          : "人物资料已保存，请审核后继续绑定活动角色。",
      );
    } else {
      setReason("");
      setNotice(kind === "role.assign" ? "活动角色绑定已确认。" : "角色撤销已确认，历史记录保留。");
      await loadRoles();
    }
  }
  async function retryWrite() {
    if (!write.pending) return;
    const kind = write.pending.kind;
    const result = await write.execute<Person | InstanceRole>();
    if (result) await finishWrite(result, kind);
  }
  async function assignRole() {
    if (blocked || loading || rolesLoading || rolesError) return;
    if (!instanceId || !eligiblePeople.some(({ id }) => id === selectedPerson) || !reason.trim()) {
      setError("请选择活动、已审核人物并填写绑定原因");
      return;
    }
    setError("");
    setNotice("");
    const result = await write.execute<InstanceRole>({
      kind: "role.assign",
      label: `绑定活动角色：${roleLabels[roleCode]}`,
      path: `/instances/${instanceId}/roles`,
      method: "POST",
      body: JSON.stringify({
        people_profile_id: selectedPerson,
        role_code: roleCode,
        grant_reason: reason.trim(),
      }),
    });
    if (result) await finishWrite(result, "role.assign");
  }
  async function revokeRole(role: InstanceRole, revokeReason: string) {
    setRoleToRevoke(null);
    if (write.blocked || loading || rolesLoading || rolesError ||
      role.instance_id !== instanceId || !roles.some((item) => item.id === role.id && item.version === role.version)) {
      setRolesError("角色已变化，请刷新核对");
      return;
    }
    setError("");
    setNotice("");
    const result = await write.execute<InstanceRole>({
      kind: "role.revoke",
      label: `撤销角色：${role.display_name}`,
      path: `/instances/${role.instance_id}/roles/${role.id}/revocations`,
      method: "POST",
      body: JSON.stringify({ expected_version: role.version, reason: revokeReason }),
    });
    if (result) await finishWrite(result, "role.revoke");
  }
  function applyProfile(next: ProfileForm) {
    setProfileToOpen(null);
    setProfileForm(next);
    setProfileBaseline(next);
    setError("");
    setNotice("");
    requestAnimationFrame(() => profileEditor.current?.querySelector("input")?.focus());
  }
  function openProfile(person?: Person) {
    if (blocked) return;
    const next = person ? {
      id: person.id,
      expectedVersion: person.version,
      displayName: person.display_name,
      headline: person.headline || "",
      introduction: person.introduction,
    } : emptyProfileForm;
    if (profileDirty) setProfileToOpen(next);
    else applyProfile(next);
  }
  function selectPerson(person: Person) {
    setSelectedPerson(person.id);
    requestAnimationFrame(() => roleEditor.current?.querySelector<HTMLElement>(
      '[data-activity-field="people_role_code"]',
    )?.focus());
  }
  async function saveProfile() {
    if (blocked || loading) return;
    const displayName = profileForm.displayName.trim(),
      headline = profileForm.headline.trim(),
      introduction = profileForm.introduction.trim();
    if (!displayName) {
      setError("人物名称不能为空");
      return;
    }
    const editing = !!profileForm.id;
    setError("");
    setNotice("");
    const kind = editing ? "profile.update" : "profile.create";
    const result = await write.execute<Person>({
      kind,
      label: `${editing ? "修改" : "新增"}人物：${displayName}`,
      path: editing ? `/people/${profileForm.id}` : "/people",
      method: editing ? "PATCH" : "POST",
      body: JSON.stringify({
        ...(editing ? { expected_version: profileForm.expectedVersion } : {}),
        display_name: displayName,
        headline,
        introduction,
      }),
    });
    if (result) await finishWrite(result, kind);
  }
  async function reviewProfile(person: Person, decision: "approved" | "rejected") {
    if (blocked || profileDirty || person.moderation_status !== "pending") return;
    setError("");
    setNotice("");
    const result = await write.execute<Person>({
      kind: "profile.review",
      label: `${decision === "approved" ? "通过" : "退回"}人物审核：${person.display_name}`,
      path: `/people/${person.id}/reviews`,
      method: "POST",
      body: JSON.stringify({ expected_version: person.version, decision }),
    });
    if (result) await finishWrite(result, "profile.review");
  }

  return (
    <div className="page-content people-profile-page">
      <OperatorWriteStatus
        pending={write.pending}
        busy={write.busy}
        error={write.error}
        onRetry={() => void retryWrite()}
      />
      <section className="metric-grid compact people-profile-metrics">
        <article className="metric blue">
          <span>人物资料</span>
          <strong>{loading ? "—" : people.length}</strong>
        </article>
        <article className="metric green">
          <span>可绑定人物</span>
          <strong>{loading ? "—" : eligiblePeople.length}</strong>
          <small>已审核且有可信绑定</small>
        </article>
        <article className="metric yellow">
          <span>当前活动角色</span>
          <strong>{rolesLoading || rolesError ? "—" : roles.length}</strong>
          <small>{selectedInstance?.instance.title || "请选择活动"}</small>
        </article>
      </section>

      <section className="panel people-workspace">
        <div className="panel-head">
          <h2>人物与活动角色</h2>
          <Button tag="button" type="button" variant="outline" icon={<RefreshIcon />}
            disabled={loading || blocked} onClick={() => { void load(); void loadRoles(); }}>
            刷新
          </Button>
        </div>
        {error && <div role="alert" className="inline-message error table-message">{error}</div>}
        {notice && <div role="status" className="inline-message success table-message">{notice}</div>}
        <div className="filter-row people-role-target">
          <label>
            目标活动
            <ActivitySelect label="目标活动" value={instanceId}
              options={instances.map((item) => ({
                value: item.instance.id,
                label: `${item.instance.title} · ${item.series_title}`,
              }))}
              filterable disabled={loading || blocked}
              onChange={(value) => {
                rolesRequest.current?.abort();
                setRoles([]);
                setRolesError("");
                setRolesLoading(true);
                setInstanceId(value);
              }} />
          </label>
        </div>
      </section>

      <div className="content-grid two-column people-profile-tables">
        <section className="panel">
          <div className="panel-head">
            <div>
              <h2><UsergroupIcon /> 人物资料</h2>
              <p>人物公开资料、审核和可信绑定。</p>
            </div>
            <Button tag="button" type="button" theme="primary" icon={<UserAddIcon />}
              disabled={blocked} onClick={() => openProfile()}>
              新增人物
            </Button>
          </div>
          <AdminTDesignTable<Person>
            data={people}
            rowKey="id"
            empty={loading ? "正在读取人物资料…" : error ? "暂时无法显示人物资料" : "暂无人物资料"}
            columns={[
              { colKey: "person", title: "人物", cell: ({ row }) => (
                <>
                  <b>{row.display_name}</b>
                  <small>{row.headline || row.introduction || "暂无简介"}</small>
                </>
              ) },
              { colKey: "profile_status", title: "资料状态", cell: ({ row }) => (
                <Tag variant="light" theme={row.moderation_status === "approved" ? "success" : "default"}>
                  {statusLabels[row.profile_status] || row.profile_status} ·{" "}
                  {statusLabels[row.moderation_status] || row.moderation_status}
                </Tag>
              ) },
              { colKey: "binding", title: "绑定状态", className: "people-binding-cell", cell: ({ row }) => (
                <>
                  <Tag variant="light" theme={row.has_active_binding ? "success" : "default"}>
                    {row.has_active_binding ? "可信绑定" : "未绑定"}
                  </Tag>
                  {canManageBindings &&
                    (row.has_active_binding ||
                      (row.profile_status === "published" && row.moderation_status === "approved")) && (
                      <fieldset disabled={blocked} className="editor-fieldset">
                        <PeopleBindingControls key={row.id} person={row}
                          onComplete={async (message) => {
                            if (message) setNotice(message);
                            await load();
                          }} />
                      </fieldset>
                    )}
                </>
              ) },
              { colKey: "actions", title: "操作", cell: ({ row }) => (
                <div className="people-row-actions">
                  <Button tag="button" type="button" variant="text" theme="primary"
                    icon={<EditIcon />} disabled={blocked} onClick={() => openProfile(row)}>
                    编辑
                  </Button>
                  {row.moderation_status === "pending" && (
                    <>
                      <Button tag="button" type="button" variant="text" theme="success"
                        icon={<CheckCircleIcon />} disabled={blocked || profileDirty}
                        onClick={() => void reviewProfile(row, "approved")}>
                        通过
                      </Button>
                      <Button tag="button" type="button" variant="text" theme="danger"
                        icon={<CloseCircleIcon />} disabled={blocked || profileDirty}
                        onClick={() => void reviewProfile(row, "rejected")}>
                        退回
                      </Button>
                    </>
                  )}
                  <Button tag="button" type="button" variant="text" theme="primary" icon={<UserAddIcon />}
                    disabled={blocked || !row.has_active_binding || row.profile_status !== "published" ||
                      row.moderation_status !== "approved"}
                    onClick={() => selectPerson(row)}>
                    选择
                  </Button>
                </div>
              ) },
            ]}
          />
        </section>

        <section className="panel">
          <div className="panel-head">
            <h2><SecuredIcon /> 当前角色</h2>
          </div>
          {rolesError && (
            <p role="alert" className="inline-message error">
              角色加载失败：{rolesError}。请刷新重试。
            </p>
          )}
          <AdminTDesignTable<InstanceRole>
            data={roles}
            rowKey="id"
            empty={rolesLoading ? "正在读取当前活动角色…" : rolesError ? "暂时无法显示当前角色" : "当前活动暂无角色"}
            columns={[
              { colKey: "person", title: "人物", cell: ({ row }) => (
                <>
                  <b>{row.display_name}</b>
                  <small>{formatShanghaiDateTime(row.granted_at)}</small>
                </>
              ) },
              { colKey: "role_code", title: "角色", cell: ({ row }) => (
                <Tag theme="primary" variant="light">{roleLabels[row.role_code] || row.role_code}</Tag>
              ) },
              { colKey: "grant_reason", title: "授权原因" },
              { colKey: "actions", title: "操作", cell: ({ row }) => (
                <Button tag="button" type="button" variant="text" theme="danger" icon={<StopCircleIcon />}
                  aria-label={`撤销${row.display_name}角色`} disabled={blocked || loading || rolesLoading || !!rolesError}
                  onClick={() => setRoleToRevoke(row)}>
                  撤销
                </Button>
              ) },
            ]}
          />
        </section>
      </div>

      <section ref={profileEditor} className="panel editor-form people-profile-editor">
        <div className="panel-head">
          <div>
            <h2><EditIcon /> {profileForm.id ? "编辑人物资料" : "新增人物资料"}</h2>
            <p>保存公开资料后重新进入待审核状态，可信绑定保留。</p>
          </div>
          {profileForm.id && (
            <Button tag="button" type="button" variant="outline" disabled={blocked} onClick={() => openProfile()}>
              取消编辑
            </Button>
          )}
        </div>
        <div className="field-grid">
          <label>
            姓名/显示名称 <span className="required-mark" aria-hidden="true">*</span>
            <ActivityEditorInput label="姓名/显示名称" value={profileForm.displayName} maxLength={200}
              disabled={blocked} placeholder="例如：李老师" required
              onChange={(value) => setProfileForm((current) => ({ ...current, displayName: value }))} />
          </label>
          <label>
            一句话介绍
            <ActivityEditorInput label="一句话介绍" value={profileForm.headline} maxLength={200}
              disabled={blocked} placeholder="例如：AI 产品顾问"
              onChange={(value) => setProfileForm((current) => ({ ...current, headline: value }))} />
          </label>
          <label className="full">
            人物简介
            <Textarea aria-label="人物简介" rows={4} maxLength={4000} value={profileForm.introduction}
              disabled={blocked} placeholder="填写公开展示的个人介绍"
              onChange={(value) => setProfileForm((current) => ({ ...current, introduction: value }))} />
          </label>
        </div>
        <div className="editor-actions">
          <Button tag="button" type="button" theme="primary" icon={<SaveIcon />} loading={profileSaving}
            disabled={blocked || loading || !profileForm.displayName.trim()} onClick={() => void saveProfile()}>
            {profileSaving ? "提交中…" : profileForm.id ? "保存并重新审核" : "创建资料"}
          </Button>
        </div>
      </section>

      <section ref={roleEditor} className="panel editor-form people-profile-editor">
        <div className="panel-head">
          <div>
            <h2><UserAddIcon /> 绑定活动角色</h2>
            <p>选择有可信绑定且已审核的人物。每个人物在同一活动只能绑定一次相同角色。</p>
          </div>
        </div>
        <div className="field-grid">
          <label>
            人物 <span className="required-mark" aria-hidden="true">*</span>
            <ActivitySelect label="人物" value={selectedPerson} disabled={blocked || loading} required filterable
              options={eligiblePeople.map((person) => ({ value: person.id, label: person.display_name }))}
              onChange={setSelectedPerson} />
          </label>
          <label>
            活动角色 <span className="required-mark" aria-hidden="true">*</span>
            <ActivitySelect label="活动角色" field="people_role_code" value={roleCode}
              options={roleOptions} disabled={blocked || loading} required
              onChange={(value) => {
                if (Object.hasOwn(roleLabels, value)) setRoleCode(value as InstanceRole["role_code"]);
              }} />
          </label>
          <label className="full">
            绑定原因 <span className="required-mark" aria-hidden="true">*</span>
            <Textarea aria-label="绑定原因" rows={2} maxLength={500} value={reason} disabled={blocked || loading}
              placeholder="例如：本期活动主理人" required onChange={setReason} />
          </label>
        </div>
        <div className="editor-actions">
          <Button tag="button" type="button" theme="primary" icon={<UserAddIcon />}
            disabled={blocked || loading || rolesLoading || !!rolesError || !instanceId}
            onClick={() => void assignRole()}>
            绑定角色
          </Button>
        </div>
      </section>

      {profileToOpen && (
        <AdminDialog title="放弃编辑" placement="compact" onClose={() => setProfileToOpen(null)}>
          <p>{discardEditingPrompt}</p>
          <div className="admin-dialog-actions">
            <Button tag="button" type="button" variant="outline" onClick={() => setProfileToOpen(null)}>
              继续编辑
            </Button>
            <Button tag="button" type="button" theme="danger" onClick={() => applyProfile(profileToOpen)}>
              放弃修改
            </Button>
          </div>
        </AdminDialog>
      )}
      {roleToRevoke && (
        <PeopleReasonDialog title={`撤销“${roleToRevoke.display_name}”的角色`}
          description={`活动：${selectedInstance?.instance.title || "当前活动"}。原因将保留在运营审计记录中。`}
          onClose={() => setRoleToRevoke(null)}
          onConfirm={(value) => void revokeRole(roleToRevoke, value)} />
      )}
    </div>
  );
}
