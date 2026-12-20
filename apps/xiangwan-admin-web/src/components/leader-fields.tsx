"use client";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { Alert, Button, Textarea } from "tdesign-react";
import { selectedLeader } from "@/lib/leaders";
import { usePresentationRoles, type PresentationRole } from "./use-presentation-roles";
import type { InstanceLeader } from "@/lib/types";
import { ActivityEditorInput } from "./activity-editor-input";
import { ActivitySelect } from "./activity-select";
import { AdminDialog } from "./admin-dialog";
import { ConsumerUserSearch } from "./consumer-user-search";
import { UserAvatar } from "./leader-preview";

function parseTags(value: string): string[] {
  return value.split(/[,，]/).map((tag) => tag.trim()).filter(Boolean);
}

function LeaderFields({
  item,
  disabled,
  onChange,
  roles,
}: {
  item: InstanceLeader;
  disabled: boolean;
  onChange: (next: InstanceLeader) => void;
  roles: PresentationRole[];
}) {
  const [tags, setTags] = useState(item.tags.join("，"));
  useEffect(() => {
    if (JSON.stringify(parseTags(tags)) !== JSON.stringify(item.tags)) setTags(item.tags.join("，"));
  }, [item.tags, tags]);
  const roleOptions = roles
    .filter((role) => role.active || role.code === item.role)
    .map((role) => ({
      value: role.code,
      label: role.active ? role.name : `${role.name}（已停用）`,
    }));
  if (!roleOptions.some(({ value }) => value === item.role)) {
    roleOptions.unshift({ value: item.role, label: item.role_name || "当前身份" });
  }
  return (
    <div className="field-grid leader-fields">
      <label>
        本场身份 <span className="required-mark">*</span>
        <ActivitySelect
          label={`${item.nickname}本场身份`}
          value={item.role}
          options={roleOptions}
          disabled={disabled}
          required
          onChange={(role) =>
            onChange({
              ...item,
              role,
              role_name: roles.find(({ code }) => code === role)?.name,
            })
          }
        />
      </label>
      <label>
        本场标签
        <ActivityEditorInput
          label={`${item.nickname}本场标签`}
          value={tags}
          disabled={disabled}
          maxLength={300}
          placeholder="用逗号分隔，最多 8 个"
          onChange={(value) => {
            setTags(value);
            onChange({ ...item, tags: parseTags(value) });
          }}
        />
      </label>
      <label className="full">
        本场展示说明
        <Textarea
          aria-label={`${item.nickname}本场展示说明`}
          rows={3}
          maxLength={600}
          value={item.description}
          disabled={disabled}
          placeholder="选填，仅用于本期人物展示"
          onChange={(value) => onChange({ ...item, description: String(value) })}
        />
      </label>
    </div>
  );
}

export function LeaderListEditor({
  items,
  disabled,
  onChange,
}: {
  items: InstanceLeader[];
  disabled: boolean;
  onChange: (items: InstanceLeader[]) => void;
}) {
  const [adding, setAdding] = useState(false);
  const [removeUser, setRemoveUser] = useState("");
  const roles = usePresentationRoles();
  const removal = items.find((item) => item.user_id === removeUser);
  function move(index: number, delta: number) {
    const next = [...items];
    [next[index], next[index + delta]] = [next[index + delta], next[index]];
    onChange(next);
  }
  return (
    <div className="leader-list-editor">
      <p className="hint">
        身份仅用于本场展示。<Link href="/presentation-roles">管理本场身份</Link>
      </p>
      {roles.error && (
        <div role="alert">
          <Alert theme="error" message={roles.error}
            operation={<Button tag="button" type="button" variant="text" onClick={() => void roles.reload()}>
              重新加载身份
            </Button>} />
        </div>
      )}
      {items.map((item, index) => (
        <article className="leader-edit-card" key={item.user_id}>
          <div className="leader-edit-head">
            <div className="user-name-cell">
              <UserAvatar nickname={item.nickname} url={item.avatar_url} />
              <b>{item.nickname}</b>
              {!item.available && <small>用户已不可用，前台已隐藏</small>}
            </div>
            <div className="leader-edit-actions">
              <Button
                tag="button"
                type="button"
                variant="outline"
                size="small"
                disabled={disabled || index === 0}
                aria-label={`上移${item.nickname}`}
                onClick={() => move(index, -1)}
              >
                上移
              </Button>
              <Button
                tag="button"
                type="button"
                variant="outline"
                size="small"
                disabled={disabled || index === items.length - 1}
                aria-label={`下移${item.nickname}`}
                onClick={() => move(index, 1)}
              >
                下移
              </Button>
              <Button
                tag="button"
                type="button"
                variant="outline"
                theme="danger"
                size="small"
                disabled={disabled}
                onClick={() => setRemoveUser(item.user_id)}
              >
                撤销{item.nickname}身份
              </Button>
            </div>
          </div>
          <LeaderFields
            item={item}
            disabled={disabled || roles.loading || !!roles.error}
            roles={roles.items}
            onChange={(next) =>
              onChange(items.map((current, position) => (position === index ? next : current)))
            }
          />
        </article>
      ))}
      {!items.length && (
        <p className="empty-state compact">尚未添加本场领队，小程序将隐藏此模块。</p>
      )}
      <Button
        tag="button"
        type="button"
        variant="outline"
        disabled={
          disabled ||
          items.length >= 8 ||
          roles.loading ||
          !!roles.error ||
          !roles.items.some((role) => role.active)
        }
        onClick={() => setAdding(true)}
      >
        添加领队
      </Button>
      {/* Keep the search input outside the activity creation form during native IME handling. */}
      {adding && createPortal(
        <AdminDialog title="添加领队" onClose={() => setAdding(false)}>
          <div className="leader-user-picker">
            <p className="hint">头像和昵称沿用用户档案，添加后设置本场身份。</p>
            <ConsumerUserSearch
              excluded={items.map((item) => item.user_id)}
              onSelect={(user) => {
                if (disabled || items.length >= 8 || items.some((item) => item.user_id === user.id)) return;
                const role =
                  roles.items.find((item) => item.active && item.code === "leader") ||
                  roles.items.find((item) => item.active);
                if (!role) return;
                onChange([
                  ...items,
                  { ...selectedLeader(user), role: role.code, role_name: role.name },
                ]);
                setAdding(false);
              }}
            />
          </div>
        </AdminDialog>,
        document.body,
      )}
      {removal && (
        <AdminDialog title="确认撤销本场身份" placement="compact" onClose={() => setRemoveUser("")}>
          <p className="leader-removal-copy">保存后，「{removal.nickname}」的本场身份将从展示中移除，历史记录仍可查看。</p>
          <div className="admin-dialog-actions">
            <Button tag="button" type="button" variant="outline" onClick={() => setRemoveUser("")}>返回</Button>
            <Button tag="button" type="button" theme="danger" disabled={disabled}
              onClick={() => {
                if (disabled) return;
                onChange(items.filter(({ user_id }) => user_id !== removal.user_id));
                setRemoveUser("");
              }}>
              撤销身份
            </Button>
          </div>
        </AdminDialog>
      )}
    </div>
  );
}
