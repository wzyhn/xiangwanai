import type { QuestionnaireFieldType, QuestionnaireOption, InstanceQuestionnaire } from "./types";
export type CustomQuestionnaireField = {
  localId: string;
  code: string;
  type: QuestionnaireFieldType;
  label: string;
  helpText: string;
  required: boolean;
  minLength?: number | null;
  maxLength: number;
  maxSelections: number;
  options: QuestionnaireOption[];
};

export type QuestionnaireSettings = {
  version: number;
  series_version: number;
  enabled: boolean;
  scope: "series" | "instance";
  questionnaire: InstanceQuestionnaire;
};
export function isQuestionnaireChoice(type: QuestionnaireFieldType) {
  return ["single_choice", "multiple_choice", "area"].includes(type);
}
export function nextQuestionnaireCode(prefix: string, used: string[]) {
  let index = 1;
  while (used.includes(`${prefix}_${index}`)) index++;
  return `${prefix}_${index}`;
}
export function newQuestionnaireField(
  fields: CustomQuestionnaireField[] = [],
): CustomQuestionnaireField {
  return {
    localId: crypto.randomUUID(),
    code: nextQuestionnaireCode(
      "field",
      fields.map((field) => field.code.trim()),
    ),
    type: "single_line",
    label: "",
    helpText: "",
    required: false,
    minLength: null,
    maxLength: 200,
    maxSelections: 1,
    options: [],
  };
}
export function questionnaireTypeChange(
  field: CustomQuestionnaireField,
  type: QuestionnaireFieldType,
): Partial<CustomQuestionnaireField> {
  const choices = isQuestionnaireChoice(type);
  const options = choices
    ? field.options.length
      ? field.options
      : [
          { code: "option_1", label: "" },
          { code: "option_2", label: "" },
        ]
    : [];
  const withOther =
    choices && type !== "area" && !options.some((o) => o.allow_input)
      ? [
          ...options,
          {
            code: nextQuestionnaireCode(
              "other",
              options.map((o) => o.code),
            ),
            label: "其他",
            allow_input: true,
          },
        ]
      : type === "area"
        ? options.filter((o) => !o.allow_input)
        : options;
  return {
    type,
    minLength: null,
    maxLength: type === "multiline" ? 2000 : 200,
    maxSelections:
      type === "multiple_choice"
        ? Math.max(1, Math.min(field.maxSelections || 1, withOther.length))
        : 1,
    options: withOther,
  };
}
export function questionnaireDraftFields(q: InstanceQuestionnaire): CustomQuestionnaireField[] {
  return q.fields.map((f) => ({
    localId: f.field_id || crypto.randomUUID(),
    code: f.code,
    type: f.type,
    label: f.label,
    helpText: f.help_text,
    required: f.required,
    minLength: f.min_length,
    maxLength: f.max_length || 100,
    maxSelections: f.max_selections || 1,
    options: f.options.map((o) => ({ ...o })),
  }));
}
export function questionnaireFieldPayload(fields: CustomQuestionnaireField[]) {
  return fields.map((f, index) => ({
    code: f.code.trim(),
    type: f.type,
    label: f.label.trim(),
    help_text: f.helpText.trim(),
    required: f.required,
    sort_order: index,
    min_length: ["single_line", "multiline"].includes(f.type) ? f.minLength || null : null,
    max_length: ["single_line", "multiline"].includes(f.type) ? f.maxLength : null,
    max_selections: f.type === "multiple_choice" ? f.maxSelections : null,
    options: ["single_choice", "multiple_choice", "area"].includes(f.type)
      ? f.options.map((o) => ({
          code: o.code.trim(),
          label: o.label.trim(),
          ...(o.allow_input ? { allow_input: true } : {}),
        }))
      : [],
  }));
}

export function validateQuestionnaireSettings(value: QuestionnaireSettings) {
  if (
    !value ||
    !Number.isSafeInteger(value.version) ||
    value.version < 0 ||
    !Number.isSafeInteger(value.series_version) ||
    value.series_version < 0 ||
    typeof value.enabled !== "boolean" ||
    !["series", "instance"].includes(value.scope) ||
    !value.questionnaire ||
    !Array.isArray(value.questionnaire.fields) ||
    typeof value.questionnaire.configured !== "boolean" ||
    (value.enabled && !value.questionnaire.configured)
  )
    throw new Error("问卷配置读取失败，请重新读取");
  return value;
}
