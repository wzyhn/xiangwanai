-- A Series owns one activity type; new Instances inherit it under the Series
-- version fence. Unconfigured existing Series stay NULL until explicitly set
-- by an operator. No historical Series or Instance data is backfilled.
ALTER TABLE xiangwan_activity_series
    ADD COLUMN IF NOT EXISTS activity_type VARCHAR(32);

ALTER TABLE xiangwan_activity_series
    DROP CONSTRAINT IF EXISTS xiangwan_activity_series_activity_type_check,
    ADD CONSTRAINT xiangwan_activity_series_activity_type_check
        CHECK (activity_type IS NULL OR activity_type IN
            ('ai_roundtable', 'special_event', 'course', 'competition', 'custom'));
