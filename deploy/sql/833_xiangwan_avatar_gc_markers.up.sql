-- 833_xiangwan_avatar_gc_markers.up.sql
-- Durable two-phase GC state for Xiangwan consumer avatar objects.  A marker
-- is written when a canonical avatar filename is first observed without a
-- principals.avatar_url reference; deletion is allowed only after the
-- retention window and leaves a tombstone until the object is gone.

CREATE TABLE IF NOT EXISTS xiangwan_avatar_gc_markers (
    filename TEXT PRIMARY KEY,
    orphaned_at TIMESTAMPTZ NOT NULL,
    deleted_at TIMESTAMPTZ,
    CONSTRAINT xiangwan_avatar_gc_markers_filename_check
        CHECK (filename ~ '^[0-9a-f]{32}\.(jpg|png|webp)$')
);
