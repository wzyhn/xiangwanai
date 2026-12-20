package identity

import (
	"context"
	"time"
)

// AvatarReferenceChecker answers whether a generated avatar filename is still
// present in an Auth-owned Principal row.
type AvatarReferenceChecker interface {
	Referenced(context.Context, string) (bool, error)
}

// AvatarGCMarkerStore is the durable two-phase state used by the delayed
// avatar collector.
type AvatarGCMarkerStore interface {
	OrphanedAt(context.Context, string) (time.Time, bool, error)
	IsDeleted(context.Context, string) (bool, error)
	MarkOrphaned(context.Context, string) error
	Clear(context.Context, string) error
	MarkDeleted(context.Context, string) error
}

// AvatarGCLock combines the reference and marker surfaces on the same
// transaction that owns the filename advisory lock. Keeping these operations
// together avoids a MaxOpenConns=1 deadlock and closes the probe/marker race.
type AvatarGCLock interface {
	AvatarReferenceChecker
	AvatarGCMarkerStore
}

// AvatarReferenceLocker serializes an avatar GC decision with writers and
// supplies a transaction-bound lock surface to the callback.
type AvatarReferenceLocker interface {
	WithAvatarLock(context.Context, string, func(AvatarGCLock) error) error
}
