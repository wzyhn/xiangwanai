export type OperatorWrite = {
  version: 1;
  owner: string;
  operation: string;
  kind:
    | "profile.create"
    | "profile.update"
    | "profile.review"
    | "role.assign"
    | "role.revoke"
    | "template.create"
    | "template.update"
    | "template.archive"
    | "template.apply"
    | "series.create";
  label: string;
  path: string;
  method: "POST" | "PATCH" | "DELETE";
  body: string;
};

const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
const operationUUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const routes: Record<OperatorWrite["kind"], [string, string, string[]]> = {
  "profile.create": ["POST", "/people", ["display_name", "headline", "introduction"]],
  "profile.update": [
    "PATCH",
    `/people/${uuid}`,
    ["expected_version", "display_name", "headline", "introduction"],
  ],
  "profile.review": ["POST", `/people/${uuid}/reviews`, ["expected_version", "decision"]],
  "role.assign": [
    "POST",
    `/instances/${uuid}/roles`,
    ["people_profile_id", "role_code", "grant_reason"],
  ],
  "role.revoke": [
    "POST",
    `/instances/${uuid}/roles/${uuid}/revocations`,
    ["expected_version", "reason"],
  ],
  "template.create": [
    "POST",
    "/questionnaire-templates",
    ["name", "description", "privacy_purpose", "privacy_policy_version", "fields"],
  ],
  "template.update": [
    "PATCH",
    `/questionnaire-templates/${uuid}`,
    [
      "expected_version",
      "name",
      "description",
      "privacy_purpose",
      "privacy_policy_version",
      "fields",
    ],
  ],
  "template.archive": ["DELETE", `/questionnaire-templates/${uuid}`, ["expected_version"]],
  "template.apply": [
    "POST",
    `/questionnaire-templates/${uuid}/assignments`,
    [
      "instance_id",
      "expected_instance_version",
      "expected_template_version",
      "expected_assignment_version",
    ],
  ],
  "series.create": ["POST", "/series", ["title", "home_visible", "activity_type"]],
};

export function parseOperatorWrite(raw: string, owner: string): OperatorWrite {
  const value = JSON.parse(raw) as OperatorWrite;
  if (
    !value ||
    Array.isArray(value) ||
    value.version !== 1 ||
    value.owner !== owner ||
    !new RegExp(`^${uuid}$`).test(owner) ||
    !operationUUID.test(value.operation) ||
    typeof value.label !== "string" ||
    !value.label ||
    value.label.length > 300 ||
    !Object.hasOwn(routes, value.kind)
  )
    throw new Error("恢复记录不属于当前账号或已损坏，请使用原账号核对操作。");
  const [method, path, keys] = routes[value.kind];
  if (
    value.method !== method ||
    !new RegExp(`^${path}$`).test(value.path) ||
    typeof value.body !== "string" ||
    value.body.length > 100_000 ||
    Object.keys(value).some(
      (key) =>
        !["version", "owner", "operation", "kind", "label", "path", "method", "body"].includes(key),
    )
  )
    throw new Error("原请求恢复记录不完整，尚未提交新操作。");
  const body = JSON.parse(value.body) as Record<string, unknown>;
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    keys.some((key) => !Object.hasOwn(body, key)) ||
    Object.keys(body).some((key) => !keys.includes(key)) ||
    keys.some(
      (key) =>
        key.startsWith("expected_") &&
        (!Number.isSafeInteger(body[key]) ||
          Number(body[key]) < (key === "expected_assignment_version" ? 0 : 1)),
    )
  )
    throw new Error("原请求内容或版本无法核对，尚未提交新操作。");
  return value;
}
