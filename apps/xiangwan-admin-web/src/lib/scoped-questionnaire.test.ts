import test from "node:test";
import assert from "node:assert/strict";
import {
  questionnaireDraftFields,
  questionnaireFieldPayload,
  newQuestionnaireField,
  questionnaireTypeChange,
} from "./scoped-questionnaire.ts";
import type { InstanceQuestionnaire } from "./types";
test("questionnaire roundtrip preserves required, constraints and selected options", () => {
  const q: InstanceQuestionnaire = {
    configured: true,
    fields: [
      {
        field_id: "id",
        code: "role",
        type: "single_line",
        label: "职业",
        help_text: "提示",
        required: true,
        sort_order: 8,
        min_length: 3,
        max_length: 100,
        options: [],
      },
    ],
  };
  const draft = questionnaireDraftFields(q),
    wire = questionnaireFieldPayload(draft);
  assert.equal(wire[0].min_length, 3);
  assert.equal(wire[0].max_length, 100);
  assert.equal(wire[0].required, true);
  assert.equal(wire[0].sort_order, 0);
  assert.equal(Object.hasOwn(wire[0], "localId"), false);
});
test("editing copied questionnaire options cannot mutate the source template", () => {
  const q: InstanceQuestionnaire = {
    configured: true,
    fields: [
      {
        field_id: "id",
        code: "role",
        type: "single_choice",
        label: "职业",
        help_text: "",
        required: false,
        sort_order: 0,
        options: [{ code: "a", label: "开发" }],
      },
    ],
  };
  const draft = questionnaireDraftFields(q);
  draft[0].options[0].label = "编辑";
  assert.equal(q.fields[0].options[0].label, "开发");
  assert.equal(questionnaireFieldPayload(draft)[0].options[0].label, "编辑");
});

test("changing between choice types retains option identities and order", () => {
  const field = newQuestionnaireField();
  Object.assign(field, questionnaireTypeChange(field, "single_choice"));
  field.options = [
    { code: "original_b", label: "产品" },
    { code: "original_a", label: "AI" },
  ];
  const patch = questionnaireTypeChange(field, "multiple_choice");
  assert.deepEqual(patch.options?.slice(0, 2), field.options);
  assert.equal(patch.options?.[2].allow_input, true);
  assert.equal(patch.maxSelections, 1);
  assert.deepEqual(
    questionnaireTypeChange({ ...field, ...patch }, "single_choice").options,
    patch.options,
  );
});

test("unsaved template fields get distinct local identities and preserve codes in payloads", () => {
  const first = newQuestionnaireField();
  const second = newQuestionnaireField([first]);
  assert.notEqual(first.code, second.code);
  const fields = [first, second].map((field, sort_order) => ({
    ...field,
    field_id: "",
    help_text: "",
    sort_order,
  }));
  const drafts = questionnaireDraftFields({ configured: true, fields });
  assert.ok(drafts[0].localId);
  assert.notEqual(drafts[0].localId, drafts[1].localId);
  assert.deepEqual(
    questionnaireFieldPayload(drafts).map((field) => field.code),
    [first.code, second.code],
  );
});
