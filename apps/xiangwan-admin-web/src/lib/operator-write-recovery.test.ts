import test from "node:test";
import assert from "node:assert/strict";
import { parseOperatorWrite } from "./operator-write-recovery.ts";

const owner = "55555555-5555-4555-8555-000000000001";
const request = {
  version: 1,
  owner,
  operation: "55555555-5555-4555-8555-000000000002",
  kind: "profile.create",
  label: "新增人物",
  path: "/people",
  method: "POST",
  body: JSON.stringify({ display_name: "测试人物", headline: "", introduction: "介绍" }),
};
test("recovery preserves exact body and operation for the original operator", () => {
  assert.deepEqual(parseOperatorWrite(JSON.stringify(request), owner), request);
  assert.throws(() =>
    parseOperatorWrite(JSON.stringify(request), "55555555-5555-4555-8555-000000000003"),
  );
});
test("recovery rejects unrelated routes, additional payload keys, malformed and missing versions", () => {
  for (const patch of [
    { path: "https://example.com/people" },
    { path: "/people?x=1" },
    { method: "DELETE" },
    { operation: "wrong" },
    { kind: "toString" },
    { body: '{"display_name":"x","headline":"","introduction":"","principal_id":"caller"}' },
  ])
    assert.throws(() => parseOperatorWrite(JSON.stringify({ ...request, ...patch }), owner));
  assert.throws(() => parseOperatorWrite("null", owner));
  const apply = {
    ...request,
    kind: "template.apply",
    path: `/questionnaire-templates/${owner}/assignments`,
    body: JSON.stringify({
      instance_id: owner,
      expected_instance_version: 1,
      expected_template_version: 2,
      expected_assignment_version: 0,
    }),
  };
  assert.equal(parseOperatorWrite(JSON.stringify(apply), owner).body, apply.body);
  assert.throws(() =>
    parseOperatorWrite(
      JSON.stringify({
        ...apply,
        body: JSON.stringify({
          instance_id: owner,
          expected_instance_version: 1,
          expected_template_version: 0,
          expected_assignment_version: 0,
        }),
      }),
      owner,
    ),
  );
});
