CREATE OR REPLACE FUNCTION xiangwan_valid_questionnaire_options(options JSONB)
RETURNS BOOLEAN
LANGUAGE plpgsql
IMMUTABLE
STRICT
PARALLEL SAFE
AS $$
DECLARE
    option_value JSONB;
    option_code TEXT;
    option_label TEXT;
    input_count INTEGER := 0;
    seen_codes TEXT[] := ARRAY[]::TEXT[];
BEGIN
    IF JSONB_TYPEOF(options) <> 'array' OR JSONB_ARRAY_LENGTH(options) > 100 THEN
        RETURN FALSE;
    END IF;

    FOR option_value IN SELECT value FROM JSONB_ARRAY_ELEMENTS(options)
    LOOP
        IF JSONB_TYPEOF(option_value) <> 'object'
           OR NOT (option_value ? 'code')
           OR NOT (option_value ? 'label')
           OR option_value - ARRAY['code', 'label', 'allow_input'] <> '{}'::JSONB
           OR (option_value ? 'allow_input' AND JSONB_TYPEOF(option_value -> 'allow_input') <> 'boolean')
           OR JSONB_TYPEOF(option_value -> 'code') <> 'string'
           OR JSONB_TYPEOF(option_value -> 'label') <> 'string' THEN
            RETURN FALSE;
        END IF;

        IF option_value -> 'allow_input' = 'true'::JSONB THEN
            input_count := input_count + 1;
            IF input_count > 1 THEN RETURN FALSE; END IF;
        END IF;
        option_code := option_value ->> 'code';
        option_label := option_value ->> 'label';
        IF option_code !~ '^[a-z][a-z0-9_]{0,63}$'
           OR option_label <> BTRIM(option_label)
           OR CHAR_LENGTH(option_label) NOT BETWEEN 1 AND 100
           OR option_code = ANY(seen_codes) THEN
            RETURN FALSE;
        END IF;
        seen_codes := ARRAY_APPEND(seen_codes, option_code);
    END LOOP;
    RETURN TRUE;
END;
$$;

-- Roll forward: immutable options opt in to bounded Other text.
CREATE OR REPLACE FUNCTION xiangwan_valid_questionnaire_answer(
    field_type TEXT,
    is_required BOOLEAN,
    min_length INTEGER,
    max_length INTEGER,
    max_selections INTEGER,
    options JSONB,
    answer_values JSONB
)
RETURNS BOOLEAN
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
AS $$
DECLARE
    answer_value JSONB;
    answer_text TEXT;
    answer_count INTEGER;
    option_code TEXT;
    option_input TEXT;
    option_value JSONB;
    seen_values TEXT[] := ARRAY[]::TEXT[];
BEGIN
    IF JSONB_TYPEOF(answer_values) <> 'array' THEN
        RETURN FALSE;
    END IF;
    answer_count := JSONB_ARRAY_LENGTH(answer_values);
    IF answer_count > 100 OR (is_required AND answer_count = 0) THEN
        RETURN FALSE;
    END IF;
    IF field_type IN ('single_choice', 'area', 'single_line', 'multiline')
       AND answer_count > 1 THEN
        RETURN FALSE;
    END IF;
    IF field_type = 'multiple_choice'
       AND (max_selections IS NULL OR answer_count > max_selections) THEN
        RETURN FALSE;
    END IF;

    FOR answer_value IN SELECT value FROM JSONB_ARRAY_ELEMENTS(answer_values)
    LOOP
        IF JSONB_TYPEOF(answer_value) <> 'string' THEN
            RETURN FALSE;
        END IF;
        answer_text := answer_value #>> '{}';
        IF field_type IN ('single_choice', 'multiple_choice', 'area') THEN
            option_code := SPLIT_PART(answer_text, ':', 1);
            SELECT value INTO option_value FROM JSONB_ARRAY_ELEMENTS(options)
              WHERE value ->> 'code' = option_code;
            IF NOT FOUND OR option_code = ANY(seen_values) THEN RETURN FALSE; END IF;
            seen_values := ARRAY_APPEND(seen_values, option_code);
            IF option_value -> 'allow_input' = 'true'::JSONB THEN
                option_input := SUBSTRING(answer_text FROM CHAR_LENGTH(option_code) + 2);
                IF field_type = 'area' OR POSITION(':' IN answer_text) = 0
                   OR BTRIM(option_input, U&'\0009\000A\000B\000C\000D\0020\0085\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000') = ''
                   OR CHAR_LENGTH(option_input) > 200 THEN
                    RETURN FALSE;
                END IF;
            ELSIF option_code <> answer_text THEN RETURN FALSE;
            END IF;
        ELSIF field_type IN ('single_line', 'multiline') THEN
            IF BTRIM(answer_text) = ''
               OR CHAR_LENGTH(answer_text) < COALESCE(min_length, 0)
               OR CHAR_LENGTH(answer_text) > max_length
               OR (
                   field_type = 'single_line'
                   AND answer_text ~ E'[\\r\\n]'
               ) THEN
                RETURN FALSE;
            END IF;
        ELSE
            RETURN FALSE;
        END IF;
    END LOOP;
    RETURN TRUE;
END;
$$;

-- All-status administrator reads use this index; workers keep their explicit filters.
CREATE INDEX IF NOT EXISTS xw_refund_cases_tenant_all_queue_idx
    ON xiangwan_refund_cases (tenant_id, created_at, id);
