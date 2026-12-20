import test from "node:test";
import assert from "node:assert/strict";
import {
  validateActivityQuestionnaireConfig,
  validateQuestionnaireConfig,
} from "./questionnaire-config.ts";

test("inherited activity questionnaire does not validate unsent local fields", () => {
  const draft = {
    inherit: true,
    enabled: true,
    privacyPurpose: "",
    privacyPolicyVersion: "",
    fields: [
      {
        code: "role",
        type: "single_line" as const,
        label: "",
        maxLength: 100,
        maxSelections: 1,
        options: [],
      },
    ],
  };
  assert.equal(validateActivityQuestionnaireConfig(draft), "");
  assert.match(validateActivityQuestionnaireConfig({ ...draft, inherit: false }), /用途/);
  assert.match(
    validateActivityQuestionnaireConfig({ ...draft, inherit: false, fields: [] }),
    /至少添加一个问题/,
  );
});

test("disabled authored questionnaire keeps validating retained definitions", () => {
  assert.match(
    validateActivityQuestionnaireConfig({
      inherit: false,
      enabled: false,
      privacyPurpose: "用途",
      privacyPolicyVersion: "privacy-v1",
      fields: [
        {
          code: "role",
          type: "single_line",
          label: "",
          maxLength: 100,
          maxSelections: 1,
          options: [],
        },
      ],
    }),
    /标题/,
  );
});

test("questionnaire validation applies to a non-custom activity", () => {
  assert.equal(
    validateQuestionnaireConfig({
      privacyPurpose: "用于课程报名",
      privacyPolicyVersion: "privacy-v1",
      fields: [
        {
          code: "role",
          type: "single_line",
          label: "职业",
          maxLength: 100,
          maxSelections: 1,
          options: [],
        },
      ],
    }),
    "",
  );
});

test("questionnaire validation keeps the platform-only form optional", () => {
  assert.equal(
    validateQuestionnaireConfig({
      privacyPurpose: "",
      privacyPolicyVersion: "",
      fields: [],
    }),
    "",
  );
});
