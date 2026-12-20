package postgres

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"regexp"
	"time"
)

// ErrInvalidAvatarGCMarkerQuery marks an avatar marker call that cannot be
// executed because the database, context, or filename is invalid.
var ErrInvalidAvatarGCMarkerQuery = errors.New(
	"invalid xiangwan avatar GC marker query",
)

var avatarFilenamePattern = regexp.MustCompile(`^[0-9a-f]{32}\.(jpg|png|webp)$`)

// AvatarGCMarkerStore persists the first observation that an immutable
// Xiangwan consumer avatar lost every principals.avatar_url reference.  The
// deleted_at tombstone prevents a future collector from treating an
// interrupted filesystem delete as a new live object.
type AvatarGCMarkerStore struct{}

// AvatarGCMarkerDB is the minimal database surface needed by the marker
// adapter. It intentionally matches CoverGCMarkerDB so runtime wiring can
// pass the same *sql.DB without exposing a broader repository.
type AvatarGCMarkerDB interface {
	RowQueryer
	RowExecer
}

func NewAvatarGCMarkerStore() *AvatarGCMarkerStore {
	return &AvatarGCMarkerStore{}
}

func (store *AvatarGCMarkerStore) OrphanedAt(
	ctx context.Context,
	database RowQueryer,
	filename string,
) (time.Time, bool, error) {
	if store == nil || ctx == nil || database == nil ||
		!avatarFilenamePattern.MatchString(filename) {
		return time.Time{}, false, ErrInvalidAvatarGCMarkerQuery
	}
	var orphanedAt time.Time
	err := database.QueryRowContext(ctx, `
SELECT orphaned_at
FROM xiangwan_avatar_gc_markers
WHERE filename = $1
`, filename).Scan(&orphanedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return time.Time{}, false, nil
	}
	if err != nil {
		return time.Time{}, false, fmt.Errorf(
			"read xiangwan avatar GC marker: %w", err,
		)
	}
	return orphanedAt.UTC(), true, nil
}

func (store *AvatarGCMarkerStore) IsDeleted(
	ctx context.Context,
	database RowQueryer,
	filename string,
) (bool, error) {
	if store == nil || ctx == nil || database == nil ||
		!avatarFilenamePattern.MatchString(filename) {
		return false, ErrInvalidAvatarGCMarkerQuery
	}
	var deleted bool
	err := database.QueryRowContext(ctx, `
SELECT deleted_at IS NOT NULL
FROM xiangwan_avatar_gc_markers
WHERE filename = $1
`, filename).Scan(&deleted)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf(
			"read xiangwan avatar deletion tombstone: %w", err,
		)
	}
	return deleted, nil
}

func (store *AvatarGCMarkerStore) MarkOrphaned(
	ctx context.Context,
	database RowExecer,
	filename string,
) error {
	if store == nil || ctx == nil || database == nil ||
		!avatarFilenamePattern.MatchString(filename) {
		return ErrInvalidAvatarGCMarkerQuery
	}
	_, err := database.ExecContext(ctx, `
INSERT INTO xiangwan_avatar_gc_markers (filename, orphaned_at)
VALUES ($1, NOW())
ON CONFLICT (filename) DO NOTHING
`, filename)
	if err != nil {
		return fmt.Errorf("mark xiangwan avatar GC marker: %w", err)
	}
	return nil
}

func (store *AvatarGCMarkerStore) Clear(
	ctx context.Context,
	database RowExecer,
	filename string,
) error {
	if store == nil || ctx == nil || database == nil ||
		!avatarFilenamePattern.MatchString(filename) {
		return ErrInvalidAvatarGCMarkerQuery
	}
	_, err := database.ExecContext(ctx, `
DELETE FROM xiangwan_avatar_gc_markers
WHERE filename = $1
`, filename)
	if err != nil {
		return fmt.Errorf("clear xiangwan avatar GC marker: %w", err)
	}
	return nil
}

// MarkDeleted writes the tombstone before the object is removed.  A future
// reference probe sees the marker and only retries the filesystem removal;
// it never resets the retention clock for the same filename.
func (store *AvatarGCMarkerStore) MarkDeleted(
	ctx context.Context,
	database RowExecer,
	filename string,
) error {
	if store == nil || ctx == nil || database == nil ||
		!avatarFilenamePattern.MatchString(filename) {
		return ErrInvalidAvatarGCMarkerQuery
	}
	_, err := database.ExecContext(ctx, `
INSERT INTO xiangwan_avatar_gc_markers (filename, orphaned_at, deleted_at)
VALUES ($1, NOW(), NOW())
ON CONFLICT (filename) DO UPDATE
SET deleted_at = COALESCE(xiangwan_avatar_gc_markers.deleted_at, EXCLUDED.deleted_at)
`, filename)
	if err != nil {
		return fmt.Errorf("mark xiangwan deleted avatar: %w", err)
	}
	return nil
}
