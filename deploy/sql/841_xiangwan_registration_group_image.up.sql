-- Optional per-Instance joining poster, disclosed by the owned registration
-- detail only after current registration/access facts permit it. New Instances
-- and copies default to empty; no historical QR code is inherited or backfilled.
SET LOCAL lock_timeout = '5s';

ALTER TABLE xiangwan_activity_instances
    ADD COLUMN IF NOT EXISTS group_join_image_url TEXT NOT NULL DEFAULT '';

ALTER TABLE xiangwan_activity_instances
    ALTER COLUMN group_join_image_url SET DEFAULT '',
    ALTER COLUMN group_join_image_url SET NOT NULL,
    DROP CONSTRAINT IF EXISTS xiangwan_instance_group_join_image_check;

ALTER TABLE xiangwan_activity_instances
    ADD CONSTRAINT xiangwan_instance_group_join_image_check CHECK (
        group_join_image_url = ''
        OR group_join_image_url ~ '^/api/v1/xiangwan/covers/[0-9a-f]{32}\.(jpg|png|webp)$'
        OR (
            CHAR_LENGTH(group_join_image_url) BETWEEN 9 AND 2048
            AND group_join_image_url ~ '^https://[^[:space:]]+$'
            AND POSITION('#' IN group_join_image_url) = 0
        )
    );
