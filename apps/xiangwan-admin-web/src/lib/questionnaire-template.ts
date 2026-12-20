import type { QuestionnaireFieldType } from "./types";

export type TemplateFieldDraft = {
  code: string;
  type: QuestionnaireFieldType;
  label: string;
  helpText: string;
  required: boolean;
  minLength: string;
  maxLength: string;
  maxSelections: string;
  options: string;
};

const choiceTypes = new Set<QuestionnaireFieldType>(["single_choice", "multiple_choice", "area"]);

export function isTemplateChoiceFieldType(type: QuestionnaireFieldType) {
  return choiceTypes.has(type);
}

export function parseTemplateOptions(value: string) {
  const lines = value
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const used = new Set(
    lines
      .filter((line) => line.indexOf("=") > 0)
      .map((line) => line.slice(0, line.indexOf("=")).trim()),
  );
  return lines.map((line) => {
    const separator = line.indexOf("=");
    if (separator > 0)
      return { code: line.slice(0, separator).trim(), label: line.slice(separator + 1).trim() };
    let code = line.toLowerCase().replace(/[^a-z0-9_]/g, "_");
    if (!/^[a-z][a-z0-9_]{0,63}$/.test(code) || used.has(code)) {
      let index = 1;
      while (used.has(`option_${index}`)) index++;
      code = `option_${index}`;
    }
    used.add(code);
    return { code, label: line };
  });
}

export function buildTemplateFields(fields: TemplateFieldDraft[]) {
  return fields.map((field, index) => ({
    code: field.code.trim(),
    type: field.type,
    label: field.label.trim(),
    help_text: field.helpText.trim(),
    required: field.required,
    sort_order: index,
    min_length: choiceTypes.has(field.type) || !field.minLength ? null : Number(field.minLength),
    max_length: choiceTypes.has(field.type) || !field.maxLength ? null : Number(field.maxLength),
    max_selections:
      field.type === "multiple_choice" && field.maxSelections ? Number(field.maxSelections) : null,
    options: choiceTypes.has(field.type) ? parseTemplateOptions(field.options) : [],
  }));
}
