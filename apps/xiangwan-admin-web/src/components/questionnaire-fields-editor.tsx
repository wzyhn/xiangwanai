"use client";
import { useEffect, useId, useState, type ReactNode } from "react";
import { Alert, Button, Card, Checkbox, Link } from "tdesign-react";
import { AddIcon, ChevronDownIcon, ChevronUpIcon, CloseIcon, DeleteIcon } from "tdesign-icons-react";
import { ActivityEditorInput } from "./activity-editor-input";
import { ActivitySelect } from "./activity-select";
import { allPages, displayError } from "@/lib/api";
import { validateQuestionnaireConfig } from "@/lib/questionnaire-config";
import type {
  QuestionnaireFieldType,
  QuestionnaireOption,
  QuestionnaireTemplate,
} from "@/lib/types";
import {
  isQuestionnaireChoice,
  questionnaireDraftFields,
  newQuestionnaireField,
  nextQuestionnaireCode,
  questionnaireTypeChange,
} from "@/lib/scoped-questionnaire";
import type { CustomQuestionnaireField } from "@/lib/scoped-questionnaire";

const fieldTypes: { value: QuestionnaireFieldType; label: string }[] = [
  { value: "single_line", label: "单行文本" },
  { value: "multiline", label: "多行文本" },
  { value: "single_choice", label: "单选" },
  { value: "multiple_choice", label: "多选" },
  { value: "area", label: "地区" },
];

function QuestionnaireAdvancedFields({
  children,
  disabled,
}: {
  children: ReactNode;
  disabled: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  return (
    <div className="questionnaire-advanced">
      <Button
        tag="button"
        type="button"
        variant="text"
        aria-expanded={expanded}
        aria-controls={id}
        disabled={disabled}
        onClick={() => setExpanded((open) => !open)}
        suffix={expanded ? <ChevronUpIcon aria-hidden /> : <ChevronDownIcon aria-hidden />}
      >
        高级设置：字段与选项编码
      </Button>
      <div id={id} hidden={!expanded}>
        <p className="brand-hero-hint">
          编码是保存答案的内部标识，不是题号。通常保留自动生成值；如需修改，以小写字母开头，只含小写字母、数字和下划线。
        </p>
        {children}
      </div>
    </div>
  );
}

export function QuestionnaireFieldsEditor({
  fields,
  onChange,
  onTemplate,
  showTemplatePicker = true,
  validationAttempted = false,
  disabled = false,
}: {
  fields: CustomQuestionnaireField[];
  onChange: (fields: CustomQuestionnaireField[]) => void;
  onTemplate?: (purpose: string, privacy: string) => void;
  showTemplatePicker?: boolean;
  validationAttempted?: boolean;
  disabled?: boolean;
}) {
  const [templates, setTemplates] = useState<QuestionnaireTemplate[]>([]);
  const [notice, setNotice] = useState("");
  useEffect(() => {
    if (!showTemplatePicker) return;
    let active = true;
    void allPages<QuestionnaireTemplate>("/questionnaire-templates")
      .then((v) => {
        if (active) setTemplates(v.items.filter((t) => t.status === "active"));
      })
      .catch((e) => {
        if (active) setNotice(displayError(e));
      });
    return () => {
      active = false;
    };
  }, [showTemplatePicker]);
  function updateQuestionnaireField(localId: string, patch: Partial<CustomQuestionnaireField>) {
    onChange(fields.map((field) => (field.localId === localId ? { ...field, ...patch } : field)));
  }

  function changeQuestionnaireFieldType(
    field: CustomQuestionnaireField,
    type: QuestionnaireFieldType,
  ) {
    updateQuestionnaireField(field.localId, questionnaireTypeChange(field, type));
  }

  function addQuestionnaireField() {
    onChange([...fields, newQuestionnaireField(fields)]);
  }

  function removeQuestionnaireField(localId: string) {
    onChange(fields.filter((field) => field.localId !== localId));
  }

  function updateQuestionnaireOption(
    localId: string,
    optionIndex: number,
    patch: Partial<QuestionnaireOption>,
  ) {
    updateQuestionnaireField(localId, {
      options:
        fields
          .find((field) => field.localId === localId)
          ?.options.map((option, index) =>
            index === optionIndex ? { ...option, ...patch } : option,
          ) || [],
    });
  }

  function addQuestionnaireOption(field: CustomQuestionnaireField) {
    if (field.options.length >= 100) return;
    updateQuestionnaireField(field.localId, {
      options: [
        ...field.options.filter((o) => !o.allow_input),
        {
          code: nextQuestionnaireCode(
            "option",
            field.options.map((o) => o.code),
          ),
          label: "",
        },
        ...field.options.filter((o) => o.allow_input),
      ],
    });
  }

  function removeQuestionnaireOption(field: CustomQuestionnaireField, optionIndex: number) {
    const options = field.options.filter((_, index) => index !== optionIndex);
    updateQuestionnaireField(field.localId, {
      options,
      maxSelections: Math.min(field.maxSelections, options.length),
    });
  }

  function move(index: number, direction: number) {
    const next = [...fields];
    const target = index + direction;
    [next[index], next[target]] = [next[target], next[index]];
    onChange(next);
  }
  return (
    <>
      {showTemplatePicker && (
        <>
          <div className="questionnaire-template-picker">
            <div className="questionnaire-select-field">
              <span>从现有模板带入</span>
              <ActivitySelect
                label="从现有模板带入"
                value=""
                options={templates.map(({ id, name }) => ({ value: id, label: name }))}
                disabled={disabled}
                onChange={(value) => {
                  const template = templates.find((item) => item.id === value);
                  if (!template) return;
                  onChange(questionnaireDraftFields({ configured: true, fields: template.fields }));
                  onTemplate?.(template.privacy_purpose, template.privacy_policy_version);
                }}
              />
            </div>
            <Link href="/questionnaire-templates" theme="primary">管理问卷库</Link>
          </div>
          {notice && (
            <div role="status">
              <Alert theme="error" message={`模板读取失败：${notice}`} />
            </div>
          )}
        </>
      )}
      <div className="questionnaire-field-list">
        {fields.map((field, index) => {
          const fieldError = validationAttempted
            ? validateQuestionnaireConfig({
                privacyPurpose: "validation",
                privacyPolicyVersion: "privacy-v1",
                fields: [field],
              }).replaceAll("第 1 个", `第 ${index + 1} 个`)
            : "";
          const invalidCode =
            !/^[a-z][a-z0-9_]{0,63}$/.test(field.code) ||
            fields.some((other) => other.localId !== field.localId && other.code === field.code);
          const choice = isQuestionnaireChoice(field.type);
          return (
            <article key={field.localId}>
              <Card
                size="small"
                className="questionnaire-field-card"
                header={
                  <div className="questionnaire-field-toolbar">
                    <div>
                      <b>问题 {index + 1}</b>
                      <p>小程序自动显示题号；新增、删除或调整顺序后连续编号。</p>
                    </div>
                    <div className="questionnaire-field-actions">
                      <Button
                        tag="button"
                        type="button"
                        size="small"
                        variant="outline"
                        disabled={disabled || index === 0}
                        onClick={() => move(index, -1)}
                        icon={<ChevronUpIcon aria-hidden />}
                      >
                        上移
                      </Button>
                      <Button
                        tag="button"
                        type="button"
                        size="small"
                        variant="outline"
                        disabled={disabled || index === fields.length - 1}
                        onClick={() => move(index, 1)}
                        icon={<ChevronDownIcon aria-hidden />}
                      >
                        下移
                      </Button>
                      <Button
                        tag="button"
                        type="button"
                        size="small"
                        theme="danger"
                        variant="text"
                        aria-label="删除字段"
                        disabled={disabled}
                        onClick={() => removeQuestionnaireField(field.localId)}
                        icon={<DeleteIcon aria-hidden />}
                      >
                        删除
                      </Button>
                    </div>
                  </div>
                }
              >
                {fieldError && (
                  <div role="alert" data-questionnaire-error tabIndex={-1}>
                    <Alert theme="error" message={fieldError} />
                  </div>
                )}
                <div className="field-grid questionnaire-field-values">
                  <div className="questionnaire-select-field">
                    <span>
                      字段类型 <span className="required-mark" aria-hidden>*</span>
                    </span>
                    <ActivitySelect
                      label="字段类型"
                      value={field.type}
                      options={fieldTypes}
                      disabled={disabled}
                      onChange={(value) =>
                        changeQuestionnaireFieldType(field, value as QuestionnaireFieldType)
                      }
                      required
                    />
                  </div>
                  <label className="full">
                    <span>
                      字段标题 <span className="required-mark" aria-hidden>*</span>
                    </span>
                    <ActivityEditorInput
                      label="字段标题"
                      value={field.label}
                      maxLength={200}
                      onChange={(label) => updateQuestionnaireField(field.localId, { label })}
                      placeholder="例如：你的职业方向"
                      disabled={disabled}
                      required
                    />
                  </label>
                  <label className="full">
                    填写提示（可选）
                    <ActivityEditorInput
                      label="填写提示（可选）"
                      value={field.helpText}
                      maxLength={500}
                      onChange={(helpText) => updateQuestionnaireField(field.localId, { helpText })}
                      placeholder="告诉报名者如何填写"
                      disabled={disabled}
                    />
                  </label>
                  <Checkbox
                    className="questionnaire-field-required"
                    checked={field.required}
                    disabled={disabled}
                    onChange={(required) => updateQuestionnaireField(field.localId, { required })}
                  >
                    必填
                  </Checkbox>
                  {(field.type === "single_line" || field.type === "multiline") && (
                    <>
                      <label>
                        最少字数（可选）
                        <ActivityEditorInput
                          label="最少字数（可选）"
                          type="number"
                          min={0}
                          max={Number.isFinite(field.maxLength) ? field.maxLength : undefined}
                          step={1}
                          value={String(field.minLength ?? "")}
                          onChange={(value) =>
                            updateQuestionnaireField(field.localId, {
                              minLength: value === "" ? null : Number(value),
                            })
                          }
                          disabled={disabled}
                        />
                        <small className="field-help">
                          留空或填 0 表示不限制最少字数；必填由上方单独设置。
                        </small>
                      </label>
                      <label>
                        <span>
                          字数上限 <span className="required-mark" aria-hidden>*</span>
                        </span>
                        <ActivityEditorInput
                          label="字数上限"
                          type="number"
                          min={1}
                          max={field.type === "single_line" ? 200 : 2000}
                          step={1}
                          value={Number.isFinite(field.maxLength) ? String(field.maxLength) : ""}
                          onChange={(value) =>
                            updateQuestionnaireField(field.localId, {
                              maxLength: value === "" ? Number.NaN : Number(value),
                            })
                          }
                          disabled={disabled}
                          required
                        />
                      </label>
                    </>
                  )}
                  {field.type === "multiple_choice" && (
                    <label>
                      <span>
                        最多选择 <span className="required-mark" aria-hidden>*</span>
                      </span>
                      <ActivityEditorInput
                        label="最多选择"
                        type="number"
                        min={1}
                        max={field.options.length || 1}
                        step={1}
                        value={Number.isFinite(field.maxSelections) ? String(field.maxSelections) : ""}
                        onChange={(value) =>
                          updateQuestionnaireField(field.localId, {
                            maxSelections: value === "" ? Number.NaN : Number(value),
                          })
                        }
                        disabled={disabled}
                        required
                      />
                    </label>
                  )}
                </div>
                <QuestionnaireAdvancedFields disabled={disabled}>
                  <label>
                    字段编码
                    <ActivityEditorInput
                      label="字段编码"
                      value={field.code}
                      maxLength={64}
                      invalid={invalidCode}
                      onChange={(code) => updateQuestionnaireField(field.localId, { code })}
                      disabled={disabled}
                    />
                  </label>
                  {invalidCode && (
                    <div role="alert">
                      <Alert
                        theme="error"
                        message="字段编码须以小写字母开头且不能重复，例如 field_1；题号会自动生成。"
                      />
                    </div>
                  )}
                  {choice && field.options.map((option, optionIndex) => (
                    <label key={optionIndex}>
                      选项 {optionIndex + 1} 编码
                      <ActivityEditorInput
                        label={`选项 ${optionIndex + 1} 编码`}
                        value={option.code}
                        readOnly={option.allow_input}
                        maxLength={64}
                        onChange={(code) => updateQuestionnaireOption(field.localId, optionIndex, { code })}
                        disabled={disabled}
                      />
                    </label>
                  ))}
                </QuestionnaireAdvancedFields>
                <Alert
                  className="questionnaire-question-preview"
                  theme="info"
                  message={`小程序题目：${index + 1}、${field.label || "请填写问题标题"}${field.required ? "（必填）" : ""}`}
                />
                {choice && (
                  <div className="questionnaire-options">
                    <p className="brand-hero-hint">
                      逐条填写选项名称；单选、多选自动带“其他”，选中后可填写最多 200 字。
                    </p>
                    {field.options.map((option, optionIndex) => (
                      <div
                        className="field-grid questionnaire-option-row"
                        key={`${field.localId}-${optionIndex}`}
                      >
                        <label>
                          选项 {optionIndex + 1}{" "}
                          <span className="required-mark" aria-hidden>*</span>
                          <ActivityEditorInput
                            label={`选项 ${optionIndex + 1} 名称`}
                            value={option.label}
                            readOnly={option.allow_input}
                            maxLength={100}
                            onChange={(label) => updateQuestionnaireOption(field.localId, optionIndex, { label })}
                            placeholder="选项名称"
                            disabled={disabled}
                            required
                          />
                        </label>
                        <Button
                          tag="button"
                          type="button"
                          theme="danger"
                          variant="text"
                          shape="square"
                          aria-label="删除选项"
                          onClick={() => removeQuestionnaireOption(field, optionIndex)}
                          disabled={disabled || field.options.length <= 1 || option.allow_input}
                          icon={<CloseIcon aria-hidden />}
                        />
                      </div>
                    ))}
                    <Button
                      tag="button"
                      type="button"
                      variant="dashed"
                      onClick={() => addQuestionnaireOption(field)}
                      disabled={disabled || field.options.length >= 100}
                      icon={<AddIcon aria-hidden />}
                    >
                      添加选项
                    </Button>
                  </div>
                )}
              </Card>
            </article>
          );
        })}
        <Button
          tag="button"
          type="button"
          variant="dashed"
          onClick={addQuestionnaireField}
          disabled={disabled || fields.length >= 100}
          icon={<AddIcon aria-hidden />}
        >
          添加报名字段
        </Button>
        {fields.length === 0 && (
          <Alert
            theme="info"
            message="不添加专属字段时，报名页仍会自动要求昵称和手机号，并在手机号旁提示“请确保手机号正确”。"
          />
        )}
      </div>
    </>
  );
}
