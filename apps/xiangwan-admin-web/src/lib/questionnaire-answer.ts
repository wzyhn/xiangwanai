import type { QuestionnaireOption } from "./types";

export function questionnaireAnswerLabel(value: string, options: QuestionnaireOption[]): string {
  const at = value.indexOf(":");
  const code = at < 0 ? value : value.slice(0, at);
  const option = options.find((o) => o.code === code);
  if (!option || (at >= 0 && !option.allow_input)) return value;
  return at < 0 ? option.label : `${option.label}：${value.slice(at + 1)}`;
}
