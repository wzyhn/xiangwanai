package identitypostgres

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/consumerprofile"
	xiangwanidentity "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/identity"
	"github.com/google/uuid"
)

var (
	ErrProfileETagConflict = errors.New("xiangwan Principal profile etag conflict")
	ErrAvatarObjectRetired = errors.New("xiangwan avatar object has been retired")
)

var consumerAvatarFilenamePattern = regexp.MustCompile(
	`^[0-9a-f]{32}\.(jpg|png|webp)$`,
)

const consumerAvatarPublicPrefix = "/api/v1/xiangwan/avatars/"

// ProfileStore maintains the Auth-owned identity projection (nickname and
// avatar) that the standalone Xiangwan runtime lets the consumer edit. It
// writes the shared principals row directly — the same table the Resolver
// creates at login — and never touches identity links, roles, or status.
type ProfileStore struct {
	database *sql.DB
}

func NewProfileStore(database *sql.DB) (*ProfileStore, error) {
	if database == nil {
		return nil, ErrInvalidResolver
	}
	return &ProfileStore{database: database}, nil
}

// ReadConsumerIdentity returns the nickname and avatar URL of one active
// Principal; suspended or deleted accounts are unavailable.
func (store *ProfileStore) ReadConsumerIdentity(
	ctx context.Context,
	principalID uuid.UUID,
) (nickname string, avatarURL string, err error) {
	if store == nil || store.database == nil || ctx == nil || principalID == uuid.Nil {
		return "", "", ErrInvalidResolver
	}
	err = store.database.QueryRowContext(ctx, `
SELECT nickname, avatar_url
FROM principals
WHERE id = $1 AND status = 'active' AND deleted_at IS NULL
`, principalID).Scan(&nickname, &avatarURL)
	if errors.Is(err, sql.ErrNoRows) {
		return "", "", ErrPrincipalUnavailable
	}
	if err != nil {
		return "", "", fmt.Errorf("read xiangwan Principal identity: %w", err)
	}
	return nickname, avatarURL, nil
}

// UpdateNickname atomically replaces one active Principal's nickname and
// returns the refreshed identity projection for the response.
func (store *ProfileStore) UpdateNickname(
	ctx context.Context,
	principalID uuid.UUID,
	nickname string,
	expectedETag string,
) (string, string, string, error) {
	if store == nil || store.database == nil || ctx == nil || principalID == uuid.Nil {
		return "", "", "", ErrInvalidResolver
	}
	if expectedETag == "" {
		return "", "", "", ErrProfileETagConflict
	}
	tx, err := store.database.BeginTx(ctx, nil)
	if err != nil {
		return "", "", "", fmt.Errorf("begin xiangwan Principal nickname update: %w", err)
	}
	committed := false
	defer func() {
		if !committed {
			_ = tx.Rollback()
		}
	}()
	var currentNickname, avatarURL string
	var avatarFileID uuid.NullUUID
	err = tx.QueryRowContext(ctx, `
SELECT nickname, avatar_url, avatar_file_id
FROM principals
WHERE id = $1 AND status = 'active' AND deleted_at IS NULL
FOR UPDATE
`, principalID).Scan(&currentNickname, &avatarURL, &avatarFileID)
	if errors.Is(err, sql.ErrNoRows) {
		return "", "", "", ErrPrincipalUnavailable
	}
	if err != nil {
		return "", "", "", fmt.Errorf("lock xiangwan Principal nickname: %w", err)
	}
	var currentFileID *uuid.UUID
	if avatarFileID.Valid {
		value := avatarFileID.UUID
		currentFileID = &value
	}
	currentETag, etagErr := consumerprofile.PrincipalProfileETag(
		principalID, currentNickname, avatarURL, currentFileID,
	)
	if etagErr != nil || currentETag != expectedETag {
		return "", "", "", ErrProfileETagConflict
	}
	var updatedNickname string
	err = tx.QueryRowContext(ctx, `
UPDATE principals
SET nickname = $2, updated_at = clock_timestamp()
WHERE id = $1 AND status = 'active' AND deleted_at IS NULL
RETURNING nickname, avatar_url
	`, principalID, nickname).Scan(&updatedNickname, &avatarURL)
	if errors.Is(err, sql.ErrNoRows) {
		return "", "", "", ErrPrincipalUnavailable
	}
	if err != nil {
		return "", "", "", fmt.Errorf("update xiangwan Principal nickname: %w", err)
	}
	updatedETag, etagErr := consumerprofile.PrincipalProfileETag(
		principalID, updatedNickname, avatarURL, currentFileID,
	)
	if etagErr != nil {
		return "", "", "", fmt.Errorf("build xiangwan Principal profile etag: %w", etagErr)
	}
	if err := tx.Commit(); err != nil {
		return "", "", "", fmt.Errorf("commit xiangwan Principal nickname update: %w", err)
	}
	committed = true
	return updatedNickname, avatarURL, updatedETag, nil
}

// UpdateAvatarURL atomically replaces one active Principal's avatar and
// returns the replaced value so the caller can best-effort remove the
// previous object. The central-files backpointer is cleared: the new avatar
// is served from the Xiangwan-local store, not from a platform file.
func (store *ProfileStore) UpdateAvatarURL(
	ctx context.Context,
	principalID uuid.UUID,
	avatarURL string,
) (previous string, err error) {
	avatarURL = strings.TrimSpace(avatarURL)
	if store == nil || store.database == nil || ctx == nil ||
		principalID == uuid.Nil || avatarURL == "" {
		return "", ErrInvalidResolver
	}
	newFilename := consumerAvatarFilename(avatarURL)
	if newFilename == "" || !strings.HasPrefix(avatarURL, consumerAvatarPublicPrefix) ||
		avatarURL != consumerAvatarPublicPrefix+newFilename {
		return "", ErrInvalidResolver
	}
	tx, err := store.database.BeginTx(ctx, nil)
	if err != nil {
		return "", fmt.Errorf("begin xiangwan Principal avatar update: %w", err)
	}
	committed := false
	defer func() {
		if !committed {
			_ = tx.Rollback()
		}
	}()
	err = tx.QueryRowContext(ctx, `
SELECT avatar_url
FROM principals
WHERE id = $1 AND status = 'active' AND deleted_at IS NULL
FOR UPDATE
`, principalID).Scan(&previous)
	if errors.Is(err, sql.ErrNoRows) {
		return "", ErrPrincipalUnavailable
	}
	if err != nil {
		return "", fmt.Errorf("lock xiangwan Principal avatar: %w", err)
	}
	filenames := make([]string, 0, 2)
	for _, value := range []string{previous, avatarURL} {
		if filename := consumerAvatarFilename(value); filename != "" {
			filenames = append(filenames, filename)
		}
	}
	sort.Strings(filenames)
	for index, filename := range filenames {
		if index > 0 && filename == filenames[index-1] {
			continue
		}
		if filename == "" {
			continue
		}
		if _, err := tx.ExecContext(ctx, `
SELECT pg_advisory_xact_lock(hashtextextended($1, 0))
`, filename); err != nil {
			return "", fmt.Errorf("lock xiangwan avatar filename: %w", err)
		}
	}
	var retired bool
	err = tx.QueryRowContext(ctx, `
SELECT deleted_at IS NOT NULL
FROM xiangwan_avatar_gc_markers
WHERE filename = $1
`, newFilename).Scan(&retired)
	if errors.Is(err, sql.ErrNoRows) {
		retired = false
	} else if err != nil {
		return "", fmt.Errorf("read xiangwan avatar retirement state: %w", err)
	}
	if retired {
		return "", ErrAvatarObjectRetired
	}
	if _, err := tx.ExecContext(ctx, `
DELETE FROM xiangwan_avatar_gc_markers
WHERE filename = $1 AND deleted_at IS NULL
`, newFilename); err != nil {
		return "", fmt.Errorf("clear xiangwan avatar GC marker: %w", err)
	}
	result, err := tx.ExecContext(ctx, `
UPDATE principals
SET avatar_url = $2, avatar_file_id = NULL, updated_at = clock_timestamp()
WHERE id = $1
`, principalID, avatarURL)
	if err != nil {
		return "", fmt.Errorf("update xiangwan Principal avatar: %w", err)
	}
	if rows, rowsErr := result.RowsAffected(); rowsErr != nil || rows != 1 {
		return "", ErrIdentityTransactionConflict
	}
	if err := tx.Commit(); err != nil {
		return "", fmt.Errorf("commit xiangwan Principal avatar update: %w", err)
	}
	committed = true
	return previous, nil
}

func consumerAvatarFilename(value string) string {
	name := strings.TrimPrefix(strings.TrimSpace(value), consumerAvatarPublicPrefix)
	if !consumerAvatarFilenamePattern.MatchString(name) {
		return ""
	}
	return name
}

// Referenced reports whether any Principal still stores the emitted Xiangwan
// avatar filename in avatar_url.  It intentionally includes inactive and
// deleted principals: those rows remain restore/audit evidence, and deleting
// an object while a historical row still points at it would break recovery.
func (store *ProfileStore) Referenced(
	ctx context.Context,
	filename string,
) (bool, error) {
	if store == nil || store.database == nil || ctx == nil ||
		!consumerAvatarFilenamePattern.MatchString(filename) {
		return false, ErrInvalidResolver
	}
	var referenced bool
	err := store.database.QueryRowContext(ctx, `
SELECT EXISTS (
    SELECT 1
    FROM principals
    WHERE avatar_url = $1
)
`, consumerAvatarPublicPrefix+filename).Scan(&referenced)
	if err != nil {
		return false, fmt.Errorf("probe xiangwan avatar reference: %w", err)
	}
	return referenced, nil
}

// WithAvatarLock serializes a GC probe/marker/delete decision with another
// operation that uses the same filename advisory lock.  The callback is run
// while the transaction holds the lock and the transaction commits only after
// the callback succeeds; this mirrors the cover GC lock contract.
func (store *ProfileStore) WithAvatarLock(
	ctx context.Context,
	filename string,
	fn func(xiangwanidentity.AvatarGCLock) error,
) error {
	if store == nil || store.database == nil || ctx == nil || fn == nil ||
		!consumerAvatarFilenamePattern.MatchString(filename) {
		return ErrInvalidResolver
	}
	tx, err := store.database.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelReadCommitted})
	if err != nil {
		return fmt.Errorf("begin xiangwan avatar reference lock: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.ExecContext(ctx, `
SELECT pg_advisory_xact_lock(hashtextextended($1, 0))
`, filename); err != nil {
		return fmt.Errorf("lock xiangwan avatar reference: %w", err)
	}
	if err := fn(&profileAvatarGCLock{tx: tx}); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit xiangwan avatar reference lock: %w", err)
	}
	return nil
}

type profileAvatarGCLock struct {
	tx *sql.Tx
}

func (lock *profileAvatarGCLock) valid(ctx context.Context, filename string) error {
	if lock == nil || lock.tx == nil || ctx == nil ||
		!consumerAvatarFilenamePattern.MatchString(filename) {
		return ErrInvalidResolver
	}
	return nil
}

func (lock *profileAvatarGCLock) Referenced(
	ctx context.Context,
	filename string,
) (bool, error) {
	if err := lock.valid(ctx, filename); err != nil {
		return false, err
	}
	var referenced bool
	if err := lock.tx.QueryRowContext(ctx, `
SELECT EXISTS (
    SELECT 1
    FROM principals
    WHERE avatar_url = $1
)
`, consumerAvatarPublicPrefix+filename).Scan(&referenced); err != nil {
		return false, fmt.Errorf("probe xiangwan avatar reference: %w", err)
	}
	return referenced, nil
}

func (lock *profileAvatarGCLock) OrphanedAt(
	ctx context.Context,
	filename string,
) (time.Time, bool, error) {
	if err := lock.valid(ctx, filename); err != nil {
		return time.Time{}, false, err
	}
	var orphanedAt time.Time
	err := lock.tx.QueryRowContext(ctx, `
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

func (lock *profileAvatarGCLock) IsDeleted(
	ctx context.Context,
	filename string,
) (bool, error) {
	if err := lock.valid(ctx, filename); err != nil {
		return false, err
	}
	var deleted bool
	err := lock.tx.QueryRowContext(ctx, `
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

func (lock *profileAvatarGCLock) MarkOrphaned(
	ctx context.Context,
	filename string,
) error {
	if err := lock.valid(ctx, filename); err != nil {
		return err
	}
	_, err := lock.tx.ExecContext(ctx, `
INSERT INTO xiangwan_avatar_gc_markers (filename, orphaned_at)
VALUES ($1, NOW())
ON CONFLICT (filename) DO NOTHING
`, filename)
	if err != nil {
		return fmt.Errorf("mark xiangwan avatar GC marker: %w", err)
	}
	return nil
}

func (lock *profileAvatarGCLock) Clear(
	ctx context.Context,
	filename string,
) error {
	if err := lock.valid(ctx, filename); err != nil {
		return err
	}
	_, err := lock.tx.ExecContext(ctx, `
DELETE FROM xiangwan_avatar_gc_markers
WHERE filename = $1
`, filename)
	if err != nil {
		return fmt.Errorf("clear xiangwan avatar GC marker: %w", err)
	}
	return nil
}

func (lock *profileAvatarGCLock) MarkDeleted(
	ctx context.Context,
	filename string,
) error {
	if err := lock.valid(ctx, filename); err != nil {
		return err
	}
	_, err := lock.tx.ExecContext(ctx, `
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
