import test from "node:test";
import assert from "node:assert/strict";
import { questionnaireAnswerLabel } from "./questionnaire-answer.ts";

test("answer labels preserve Other content including colons, and ordinary labels", () => {
  const options = [
    { code: "a", label: "产品" },
    { code: "other", label: "其他", allow_input: true },
  ];
  assert.equal(questionnaireAnswerLabel("a", options), "产品");
  assert.equal(questionnaireAnswerLabel("other:产品：教育", options), "其他：产品：教育");
  assert.equal(questionnaireAnswerLabel("a:注入", options), "a:注入");
  assert.equal(questionnaireAnswerLabel("missing", options), "missing");
});
