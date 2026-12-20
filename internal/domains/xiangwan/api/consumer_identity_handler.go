package xiangwanapi

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/wzyhn/xiangwanai/internal/capabilities/storage/publicobject"
	adminpostgres "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/admin/postgres"
	xiangwanidentity "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/identity"
	identitypostgres "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/identity/postgres"
	"github.com/wzyhn/xiangwanai/internal/pkg/errx"
	"github.com/wzyhn/xiangwanai/internal/pkg/logx"
	"github.com/wzyhn/xiangwanai/internal/pkg/response"
	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"go.uber.org/zap"
)

const (
	// maxConsumerAvatarBytes stays at the WeChat img_sec_check upstream media
	// cap: the API rejects images above 1 MiB, so a larger handler bound would
	// only surface as a provider-side refusal after upload.
	maxConsumerAvatarBytes       = 1 << 20
	maxConsumerAvatarUploadBytes = maxConsumerAvatarBytes + (1 << 20)
	maxConsumerNicknameBytes     = 4 * 1024
	maxConsumerNicknameRunes     = 64
	consumerAvatarPublicPrefix   = "/api/v1/xiangwan/avatars/"
	consumerLegacyAvatarPrefix   = consumerAvatarPublicPrefix + "legacy/"
	maxLegacyAvatarBytes         = 2 << 20
	// orphanConsumerAvatarMaxAge keeps the GC away from avatars written in the
	// last 24h: a successful upload and Principal update may be observed by
	// separate connections before the next request finishes.
	orphanConsumerAvatarMaxAge = 24 * time.Hour
	// orphanConsumerAvatarRetention is counted from the first observation that
	// a filename lost every Principal reference. Public avatar reads are
	// immutable and cacheable for a year, so replacements retain a grace window
	// before collection.
	orphanConsumerAvatarRetention = 7 * 24 * time.Hour
)

// Customer-facing moderation outcomes. These two copies are reviewed wording
// and pass the customerError rewrite whitelist verbatim; every other 400 keeps
// the generic "提交内容有误" guard.
const (
	avatarRejectedCustomerMessage              = "头像未通过内容安全审核，请更换图片"
	avatarModerationUnavailableCustomerMessage = "头像审核服务暂不可用，请稍后重试"
)

// consumerAvatarFilePattern pins every public avatar filename this handler
// ever emits: 32 lowercase hex characters plus one of the three accepted
// extensions. The pattern is the path-traversal guard for the public read.
var consumerAvatarFilePattern = regexp.MustCompile(`^[0-9a-f]{32}\.(jpg|png|webp)$`)

var consumerAvatarExtensions = map[string]string{
	"image/jpeg": ".jpg",
	"image/png":  ".png",
	"image/webp": ".webp",
}

var consumerLegacyAvatarMIMEs = map[string]bool{
	"image/gif":  true,
	"image/jpeg": true,
	"image/png":  true,
	"image/webp": true,
}

// ConsumerAvatarStore persists the immutable avatar objects behind the public
// /avatars/:filename route.
type ConsumerAvatarStore interface {
	Save(data []byte, extension string) (string, error)
	Open(name string) (*os.File, error)
	Remove(name string) error
}

// ConsumerLegacyAvatarReader reads the platform Auth avatar object referenced
// by one live Principal. The runtime implementation must enforce the current
// principal avatar_file_id binding before opening the confirmed object.
type ConsumerLegacyAvatarReader interface {
	Open(context.Context, uuid.UUID, uuid.UUID) (*publicobject.Object, error)
}

// StoredConsumerAvatar is one on-disk object observed by the delayed avatar
// GC. The filename pattern is checked again by the collector before any
// database probe or removal.
type StoredConsumerAvatar struct {
	Name    string
	ModTime time.Time
}

// ConsumerAvatarGCStore is the optional local-store surface used by the
// delayed collector. Uploads continue to work with a store that only
// implements ConsumerAvatarStore; in that case the handler never deletes.
type ConsumerAvatarGCStore interface {
	ConsumerAvatarStore
	List() ([]StoredConsumerAvatar, error)
}

// These aliases keep the API package's historical names while placing the
// transaction-bound GC contract in the dependency-free identity package.
type ConsumerAvatarReferenceChecker = xiangwanidentity.AvatarReferenceChecker
type ConsumerAvatarReferenceLocker = xiangwanidentity.AvatarReferenceLocker
type ConsumerAvatarGCMarkerStore = xiangwanidentity.AvatarGCMarkerStore
type ConsumerAvatarGCLock = xiangwanidentity.AvatarGCLock

// LocalConsumerAvatarStore writes each upload into one dedicated directory
// under the runtime's local storage root. Filenames are generated
// server-side, so a stored object is immutable and safe to cache forever.
type LocalConsumerAvatarStore struct {
	root string
}

func NewLocalConsumerAvatarStore(root string) (*LocalConsumerAvatarStore, error) {
	if strings.TrimSpace(root) == "" {
		return nil, errors.New("consumer avatar storage root is empty")
	}
	if err := os.MkdirAll(root, 0o750); err != nil {
		return nil, fmt.Errorf("create consumer avatar storage: %w", err)
	}
	return &LocalConsumerAvatarStore{root: root}, nil
}

func (store *LocalConsumerAvatarStore) Save(data []byte, extension string) (string, error) {
	if _, ok := map[string]bool{".jpg": true, ".png": true, ".webp": true}[extension]; !ok {
		return "", fmt.Errorf("unsupported consumer avatar extension %q", extension)
	}
	for attempt := 0; attempt < 4; attempt++ {
		raw := make([]byte, 16)
		if _, err := rand.Read(raw); err != nil {
			return "", fmt.Errorf("generate consumer avatar name: %w", err)
		}
		name := hex.EncodeToString(raw) + extension
		path := filepath.Join(store.root, name)
		file, err := os.OpenFile(
			path,
			os.O_WRONLY|os.O_CREATE|os.O_EXCL,
			0o640,
		)
		if errors.Is(err, os.ErrExist) {
			continue
		}
		if err != nil {
			return "", fmt.Errorf("open consumer avatar: %w", err)
		}
		written, writeErr := file.Write(data)
		closeErr := file.Close()
		if writeErr != nil {
			_ = os.Remove(path)
			return "", fmt.Errorf("write consumer avatar: %w", writeErr)
		}
		if written != len(data) {
			_ = os.Remove(path)
			return "", io.ErrShortWrite
		}
		if closeErr != nil {
			_ = os.Remove(path)
			return "", fmt.Errorf("close consumer avatar: %w", closeErr)
		}
		return name, nil
	}
	return "", errors.New("unable to allocate unique consumer avatar name")
}

func (store *LocalConsumerAvatarStore) Open(name string) (*os.File, error) {
	if !consumerAvatarFilePattern.MatchString(name) {
		return nil, os.ErrNotExist
	}
	path := filepath.Join(store.root, name)
	// Lstat is intentional: os.Open follows a same-name symlink, which would
	// let an operator-created link expose an arbitrary local file through the
	// immutable public avatar route. Only a regular directory entry owned by
	// this store is readable.
	info, err := os.Lstat(path)
	if err != nil {
		return nil, os.ErrNotExist
	}
	if !info.Mode().IsRegular() {
		return nil, os.ErrNotExist
	}
	return os.Open(path)
}

// List returns regular files in the avatar root. The collector applies the
// emitted filename pattern and age cutoff; unrelated operator files are
// ignored and never become SQL probes or delete candidates.
func (store *LocalConsumerAvatarStore) List() ([]StoredConsumerAvatar, error) {
	entries, err := os.ReadDir(store.root)
	if err != nil {
		return nil, fmt.Errorf("list consumer avatar storage: %w", err)
	}
	files := make([]StoredConsumerAvatar, 0, len(entries))
	for _, entry := range entries {
		// Do not follow operator-created symlinks while collecting local files.
		// The collector must only inspect and remove regular files owned by the
		// avatar directory itself.
		if entry.Type()&os.ModeSymlink != 0 {
			continue
		}
		info, err := entry.Info()
		if err != nil || !info.Mode().IsRegular() {
			continue
		}
		files = append(files, StoredConsumerAvatar{
			Name:    entry.Name(),
			ModTime: info.ModTime(),
		})
	}
	return files, nil
}

func (store *LocalConsumerAvatarStore) Remove(name string) error {
	if !consumerAvatarFilePattern.MatchString(name) {
		return os.ErrNotExist
	}
	return os.Remove(filepath.Join(store.root, name))
}

// ConsumerAvatarPath returns the public relative path of one stored avatar.
func ConsumerAvatarPath(name string) string {
	return consumerAvatarPublicPrefix + name
}

// consumerIdentityWriter is the PostgreSQL write boundary for the two
// Auth-owned identity fields the consumer can edit in this runtime.
type consumerIdentityWriter interface {
	UpdateNickname(
		context.Context,
		uuid.UUID,
		string,
		string,
	) (nickname string, avatarURL string, principalProfileETag string, err error)
	UpdateAvatarURL(
		context.Context,
		uuid.UUID,
		string,
	) (previous string, err error)
}

// consumerAvatarGCMarkerAdapter keeps the handler independent of SQL table
// details while the runtime can reuse its existing database connection.
type consumerAvatarGCMarkerAdapter struct {
	store    *adminpostgres.AvatarGCMarkerStore
	database adminpostgres.AvatarGCMarkerDB
}

// NewConsumerAvatarGCMarkerAdapter adapts the durable marker store to the
// handler's narrow filename-only seam.
func NewConsumerAvatarGCMarkerAdapter(
	store *adminpostgres.AvatarGCMarkerStore,
	database adminpostgres.AvatarGCMarkerDB,
) ConsumerAvatarGCMarkerStore {
	return consumerAvatarGCMarkerAdapter{store: store, database: database}
}

func (adapter consumerAvatarGCMarkerAdapter) OrphanedAt(
	ctx context.Context,
	filename string,
) (time.Time, bool, error) {
	return adapter.store.OrphanedAt(ctx, adapter.database, filename)
}

func (adapter consumerAvatarGCMarkerAdapter) IsDeleted(
	ctx context.Context,
	filename string,
) (bool, error) {
	return adapter.store.IsDeleted(ctx, adapter.database, filename)
}

func (adapter consumerAvatarGCMarkerAdapter) MarkOrphaned(
	ctx context.Context,
	filename string,
) error {
	return adapter.store.MarkOrphaned(ctx, adapter.database, filename)
}

func (adapter consumerAvatarGCMarkerAdapter) Clear(
	ctx context.Context,
	filename string,
) error {
	return adapter.store.Clear(ctx, adapter.database, filename)
}

func (adapter consumerAvatarGCMarkerAdapter) MarkDeleted(
	ctx context.Context,
	filename string,
) error {
	return adapter.store.MarkDeleted(ctx, adapter.database, filename)
}

type ConsumerIdentityHandler struct {
	writer              consumerIdentityWriter
	avatars             ConsumerAvatarStore
	legacyAvatars       ConsumerLegacyAvatarReader
	principal           PrincipalResolver
	moderator           AvatarModerator
	nicknameModerator   ConsumerNicknameModerator
	registrationContact registrationContactApplication
	avatarRefs          ConsumerAvatarReferenceChecker
	gcMarkers           ConsumerAvatarGCMarkerStore
	gcMu                sync.Mutex
	gcRunning           bool
}

// SetLegacyAvatarReader wires the narrow compatibility read used for old Auth
// avatar references. A nil reader leaves the route fail closed.
func (handler *ConsumerIdentityHandler) SetLegacyAvatarReader(
	reader ConsumerLegacyAvatarReader,
) {
	if handler == nil {
		return
	}
	handler.legacyAvatars = reader
}

func NewConsumerIdentityHandler(
	writer consumerIdentityWriter,
	avatars ConsumerAvatarStore,
	principal PrincipalResolver,
	moderator AvatarModerator,
	nicknameModerator ConsumerNicknameModerator,
) *ConsumerIdentityHandler {
	return &ConsumerIdentityHandler{
		writer:            writer,
		avatars:           avatars,
		principal:         principal,
		moderator:         moderator,
		nicknameModerator: nicknameModerator,
	}
}

// SetAvatarGCDependencies enables delayed collection for the production
// local store. Dependencies are optional so existing test/dry-run handlers
// retain the fail-safe behavior of never deleting an avatar.
func (handler *ConsumerIdentityHandler) SetAvatarGCDependencies(
	references ConsumerAvatarReferenceChecker,
	markers ConsumerAvatarGCMarkerStore,
) {
	if handler == nil {
		return
	}
	handler.avatarRefs = references
	handler.gcMarkers = markers
}

func (handler *ConsumerIdentityHandler) RegisterAuthenticatedRoutes(
	group *gin.RouterGroup,
) {
	group.PATCH("/me/profile/nickname", handler.UpdateNickname)
	group.POST("/me/avatar", handler.UploadAvatar)
	group.GET("/me/registration-contact", handler.GetRegistrationContact)
	group.PATCH("/me/registration-contact", handler.UpdateRegistrationContact)
}

func (handler *ConsumerIdentityHandler) RegisterPublicRoutes(
	group *gin.RouterGroup,
) {
	group.GET("/avatars/:filename", handler.GetAvatar)
	group.HEAD("/avatars/:filename", handler.GetAvatar)
	group.GET(
		"/avatars/legacy/:principal_id/:file_id",
		handler.GetLegacyAvatar,
	)
	group.HEAD(
		"/avatars/legacy/:principal_id/:file_id",
		handler.GetLegacyAvatar,
	)
}

// UpdateNickname godoc
// @Summary Update the authenticated consumer's nickname
// @Description BUSINESS-STATE command. Tenant and Principal are server-derived from the consumer session; the trimmed nickname (1..64 runes) is content-moderated, then written only when principal_profile_etag still matches the current profile. The refreshed identity projection and new ETag are returned.
// @Tags xiangwan
// @Accept json
// @Produce json
// @Param request body ConsumerNicknameHTTPRequest true "New nickname"
// @Security BearerAuth
// @Success 200 {object} ConsumerNicknameResponse
// @Failure 400 {object} response.Body
// @Failure 401 {object} response.Body
// @Failure 403 {object} response.Body
// @Failure 409 {object} response.Body
// @Failure 503 {object} response.Body
// @Failure 500 {object} response.Body
// @Router /xiangwan/me/profile/nickname [patch]
func (handler *ConsumerIdentityHandler) UpdateNickname(c *gin.Context) {
	if handler == nil || handler.writer == nil || handler.principal == nil {
		writeError(c, errx.NewInternal("xiangwan consumer identity is unavailable"))
		return
	}
	if len(c.Request.URL.Query()) != 0 || c.ContentType() != "application/json" {
		writeError(c, errx.NewBadRequest("invalid nickname request"))
		return
	}
	payload, err := decodeConsumerNicknameRequest(c)
	if err != nil {
		writeError(c, err)
		return
	}
	principalID, err := handler.principal(c)
	if err != nil {
		writeError(c, err)
		return
	}
	nickname, ok := normalizeConsumerNickname(*payload.Nickname)
	if !ok {
		writeError(c, errx.NewBadRequest("invalid nickname"))
		return
	}
	if handler.nicknameModerator == nil {
		writeConsumerIdentityError(c, ErrNicknameModerationUnavailable)
		return
	}
	if err := handler.nicknameModerator.CheckNickname(
		c.Request.Context(), principalID, nickname,
	); err != nil {
		writeConsumerIdentityError(c, err)
		return
	}
	updatedNickname, avatarURL, principalProfileETag, err := handler.writer.UpdateNickname(
		c.Request.Context(),
		principalID,
		nickname,
		*payload.ExpectedPrincipalProfileETag,
	)
	if err != nil {
		writeConsumerIdentityError(c, err)
		return
	}
	response.OK(c, ConsumerNicknameResponse{
		Nickname:             updatedNickname,
		AvatarURL:            avatarURL,
		PrincipalProfileETag: principalProfileETag,
	})
}

// UploadAvatar godoc
// @Summary Upload the authenticated consumer's avatar
// @Description Stores one JPEG/PNG/WebP avatar (max 1 MiB) for the session Principal after a server-side WeChat img_sec_check content-security review, repoints avatar_url to the immutable public object, and returns its relative URL. A rejected or unreviewable image is refused and nothing is stored (fail closed); the replaced avatar object is kept — published avatar objects are immutable and only a delayed GC may collect stale ones.
// @Tags xiangwan
// @Accept multipart/form-data
// @Produce json
// @Param image formData file true "Avatar image"
// @Security BearerAuth
// @Success 200 {object} ConsumerAvatarResponse
// @Failure 400 {object} response.Body
// @Failure 401 {object} response.Body
// @Failure 403 {object} response.Body
// @Failure 409 {object} response.Body
// @Failure 500 {object} response.Body
// @Router /xiangwan/me/avatar [post]
func (handler *ConsumerIdentityHandler) UploadAvatar(c *gin.Context) {
	if handler == nil || handler.writer == nil || handler.avatars == nil ||
		handler.principal == nil {
		writeError(c, errx.NewInternal("xiangwan consumer identity is unavailable"))
		return
	}
	principalID, err := handler.principal(c)
	if err != nil {
		writeError(c, err)
		return
	}
	if c.ContentType() != "multipart/form-data" {
		writeError(c, errx.NewBadRequest("invalid avatar request"))
		return
	}
	// The byte reader caps the whole multipart body, framing overhead
	// included; the per-file size check below stays the real file bound.
	c.Request.Body = http.MaxBytesReader(
		c.Writer, c.Request.Body, maxConsumerAvatarUploadBytes,
	)
	fileHeader, fileErr := c.FormFile("image")
	if fileErr != nil {
		writeError(c, errx.NewBadRequest("invalid avatar request"))
		return
	}
	if fileHeader.Size > maxConsumerAvatarBytes {
		writeError(c, errx.NewBadRequest("avatar image is too large"))
		return
	}
	file, openErr := fileHeader.Open()
	if openErr != nil {
		writeError(c, errx.NewBadRequest("invalid avatar request"))
		return
	}
	defer func() { _ = file.Close() }()
	data := make([]byte, fileHeader.Size)
	if _, readErr := io.ReadFull(file, data); readErr != nil {
		writeError(c, errx.NewBadRequest("invalid avatar request"))
		return
	}
	extension, accepted := consumerAvatarExtensions[detectImageContentType(data)]
	if !accepted {
		writeError(c, errx.NewBadRequest("avatar image must be JPEG, PNG, or WebP"))
		return
	}
	// Server-side content-security gate: a direct HTTP client can bypass the
	// WeChat chooseAvatar component, so the review must happen here, before
	// anything is stored. A nil moderator means the gate was explicitly
	// disabled (local dev switch); every configured outcome is fail-closed.
	if handler.moderator != nil {
		moderationErr := handler.moderator.CheckAvatarImage(
			c.Request.Context(), data, "avatar"+extension,
		)
		switch {
		case errors.Is(moderationErr, ErrAvatarImageRejected):
			writeError(c, errx.NewBadRequest(avatarRejectedCustomerMessage))
			return
		case moderationErr != nil:
			// The WeChat client layer sanitizes transport errors (the
			// img_sec_check URL carries access_token, the token endpoint
			// carries appid/secret), so the attached error records only the
			// classified failure and can never write credentials into the
			// access log.
			_ = c.Error(moderationErr)
			writeError(c, errx.NewBadRequest(avatarModerationUnavailableCustomerMessage))
			return
		}
	}
	name, saveErr := handler.avatars.Save(data, extension)
	if saveErr != nil {
		_ = c.Error(saveErr)
		writeError(c, errx.NewInternal("avatar upload failed"))
		return
	}
	avatarURL := ConsumerAvatarPath(name)
	if _, err := handler.writer.UpdateAvatarURL(
		c.Request.Context(),
		principalID,
		avatarURL,
	); err != nil {
		// The new object is orphaned once the Principal write fails; remove it
		// best-effort so the store never accumulates unreferenced uploads.
		if removeErr := handler.avatars.Remove(name); removeErr != nil {
			_ = c.Error(fmt.Errorf("remove orphaned consumer avatar: %w", removeErr))
		}
		writeConsumerIdentityError(c, err)
		return
	}
	handler.startAvatarOrphanGC(logx.Detach(c.Request.Context()))
	// The replaced object is deliberately NOT removed: published avatar
	// objects answer immutable-cache reads forever, so an old file may still
	// be served from cache even after avatar_url moved on. Stale objects are
	// collected by a delayed GC instead (docs/architecture/upgrade-backlog.md).
	response.OK(c, ConsumerAvatarResponse{AvatarURL: avatarURL})
}

func (handler *ConsumerIdentityHandler) startAvatarOrphanGC(parent context.Context) {
	if handler == nil {
		return
	}
	handler.gcMu.Lock()
	if handler.gcRunning {
		handler.gcMu.Unlock()
		return
	}
	handler.gcRunning = true
	handler.gcMu.Unlock()
	go func() {
		defer func() {
			handler.gcMu.Lock()
			handler.gcRunning = false
			handler.gcMu.Unlock()
		}()
		ctx, cancel := context.WithTimeout(parent, 30*time.Second)
		defer cancel()
		handler.gcOrphanAvatarsContext(ctx, func(err error) {
			logx.FromContext(ctx).Error(
				"xiangwan consumer avatar orphan GC failed",
				zap.Error(err),
			)
		})
	}()
}

// gcOrphanAvatars is the synchronous test/maintenance entrypoint. Production
// uploads call startAvatarOrphanGC so a slow database or disk probe never
// extends the user-facing avatar request.
func (handler *ConsumerIdentityHandler) gcOrphanAvatars(c *gin.Context) {
	if c == nil || c.Request == nil {
		return
	}
	handler.gcOrphanAvatarsContext(c.Request.Context(), func(err error) {
		_ = c.Error(err)
	})
}

// gcOrphanAvatarsContext implements the same two-phase contract as cover GC:
// files must be older than the upload grace period, a reference probe must
// return false, and a durable orphan marker must age past the retention window
// before removal. Any missing dependency or failure leaves the object in place.
func (handler *ConsumerIdentityHandler) gcOrphanAvatarsContext(
	ctx context.Context,
	report func(error),
) {
	if handler == nil || handler.avatarRefs == nil || handler.gcMarkers == nil {
		return
	}
	locker, ok := handler.avatarRefs.(ConsumerAvatarReferenceLocker)
	if !ok {
		if report != nil {
			report(errors.New(
				"consumer avatar orphan GC requires a transaction-bound reference locker",
			))
		}
		return
	}
	gcStore, ok := handler.avatars.(ConsumerAvatarGCStore)
	if !ok {
		return
	}
	files, err := gcStore.List()
	if err != nil {
		if report != nil {
			report(fmt.Errorf("list consumer avatars for orphan GC: %w", err))
		}
		return
	}
	cutoff := time.Now().Add(-orphanConsumerAvatarMaxAge)
	for _, file := range files {
		if !consumerAvatarFilePattern.MatchString(file.Name) ||
			!file.ModTime.Before(cutoff) {
			continue
		}
		process := func(
			references ConsumerAvatarReferenceChecker,
			markers ConsumerAvatarGCMarkerStore,
		) (bool, error) {
			referenced, err := references.Referenced(ctx, file.Name)
			if err != nil {
				return false, fmt.Errorf(
					"probe consumer avatar reference %s: %w",
					file.Name,
					err,
				)
			}
			if referenced {
				return false, markers.Clear(ctx, file.Name)
			}
			deleted, err := markers.IsDeleted(ctx, file.Name)
			if err != nil {
				return false, fmt.Errorf(
					"read consumer avatar deletion state %s: %w",
					file.Name,
					err,
				)
			}
			if deleted {
				return true, nil
			}
			orphanedAt, marked, err := markers.OrphanedAt(
				ctx, file.Name,
			)
			if err != nil {
				return false, fmt.Errorf(
					"read consumer avatar GC marker %s: %w",
					file.Name,
					err,
				)
			}
			if !marked {
				return false, markers.MarkOrphaned(ctx, file.Name)
			}
			if !orphanedAt.Before(
				time.Now().Add(-orphanConsumerAvatarRetention),
			) {
				return false, nil
			}
			if err := markers.MarkDeleted(ctx, file.Name); err != nil {
				return false, err
			}
			// The marker transaction must commit before filesystem removal. A
			// committed tombstone fences a concurrent writer if removal or the
			// process crashes; the next sweep retries the idempotent removal.
			return true, nil
		}
		var remove bool
		var lockedRemove bool
		processErr := locker.WithAvatarLock(ctx, file.Name, func(lock ConsumerAvatarGCLock) error {
			var err error
			lockedRemove, err = process(lock, lock)
			return err
		})
		remove = lockedRemove
		if processErr == nil && remove {
			if err := gcStore.Remove(file.Name); err != nil && !os.IsNotExist(err) {
				processErr = fmt.Errorf(
					"remove orphan consumer avatar %s: %w",
					file.Name,
					err,
				)
			}
		}
		if processErr != nil && report != nil {
			report(processErr)
		}
	}
}

// GetAvatar godoc
// @Summary Read one Xiangwan consumer avatar image
// @Description Anonymous immutable read of one uploaded avatar; filenames are server-generated and never reused.
// @Tags xiangwan
// @Produce application/octet-stream
// @Param filename path string true "Server-generated avatar filename"
// @Success 200 {file} binary
// @Failure 404 {object} response.Body
// @Router /xiangwan/avatars/{filename} [get]
func (handler *ConsumerIdentityHandler) GetAvatar(c *gin.Context) {
	if handler == nil || handler.avatars == nil {
		writeError(c, errx.NewInternal("avatar media is unavailable"))
		return
	}
	object, err := handler.avatars.Open(c.Param("filename"))
	if err != nil {
		writeError(c, errx.NewNotFound("avatar not found"))
		return
	}
	defer func() { _ = object.Close() }()
	c.Header("Content-Type", consumerAvatarContentType(c.Param("filename")))
	c.Header("Cache-Control", "public, max-age=31536000, immutable")
	serveMediaContent(c, c.Param("filename"), object)
}

// GetLegacyAvatar serves a currently published platform avatar through the
// Xiangwan runtime. The compatibility reader owns the live Principal/file
// binding and confirmed-object checks; this handler adds the image contract
// and deliberately uses no-store because the URL remains revocable.
func (handler *ConsumerIdentityHandler) GetLegacyAvatar(c *gin.Context) {
	if handler == nil || handler.legacyAvatars == nil {
		writeError(c, errx.NewNotFound("avatar not found"))
		return
	}
	principalID, principalErr := parseCanonicalUUID(c.Param("principal_id"))
	fileID, fileErr := parseCanonicalUUID(c.Param("file_id"))
	if principalErr != nil || fileErr != nil {
		writeError(c, errx.NewBadRequest("invalid avatar reference"))
		return
	}
	object, err := handler.legacyAvatars.Open(
		c.Request.Context(), principalID, fileID,
	)
	if err != nil || !validLegacyAvatarObject(object, fileID) {
		if object != nil {
			_ = object.Close()
		}
		writeError(c, errx.NewNotFound("avatar not found"))
		return
	}
	defer func() { _ = object.Close() }()
	c.Header("Cache-Control", "no-store")
	c.Header("Content-Type", strings.ToLower(strings.TrimSpace(object.MIME)))
	serveMediaContent(c, fileID.String(), object)
}

type ConsumerNicknameHTTPRequest struct {
	Nickname                     *string `json:"nickname" binding:"required"`
	ExpectedPrincipalProfileETag *string `json:"principal_profile_etag" binding:"required"`
}

type ConsumerNicknameResponse struct {
	Nickname             string `json:"nickname"`
	AvatarURL            string `json:"avatar_url,omitempty"`
	PrincipalProfileETag string `json:"principal_profile_etag"`
}

type ConsumerAvatarResponse struct {
	AvatarURL string `json:"avatar_url"`
}

func decodeConsumerNicknameRequest(
	c *gin.Context,
) (ConsumerNicknameHTTPRequest, error) {
	c.Request.Body = http.MaxBytesReader(
		c.Writer,
		c.Request.Body,
		maxConsumerNicknameBytes,
	)
	decoder := json.NewDecoder(uniqueJSONBody(c.Request.Body))
	decoder.DisallowUnknownFields()
	var payload ConsumerNicknameHTTPRequest
	if err := decoder.Decode(&payload); err != nil {
		var maxBytesError *http.MaxBytesError
		if errors.As(err, &maxBytesError) {
			return ConsumerNicknameHTTPRequest{}, errx.New(
				errx.CodeFileTooLarge,
				"nickname request is too large",
			)
		}
		return ConsumerNicknameHTTPRequest{},
			errx.NewBadRequest("invalid nickname request body")
	}
	var trailing any
	if err := decoder.Decode(&trailing); err != io.EOF || payload.Nickname == nil ||
		payload.ExpectedPrincipalProfileETag == nil ||
		strings.TrimSpace(*payload.ExpectedPrincipalProfileETag) == "" {
		return ConsumerNicknameHTTPRequest{},
			errx.NewBadRequest("invalid nickname request body")
	}
	return payload, nil
}

// normalizeConsumerNickname trims surrounding whitespace and enforces the
// Principals column shape: 1..64 runes, no control characters.
func normalizeConsumerNickname(value string) (string, bool) {
	nickname := strings.TrimSpace(value)
	runes := utf8.RuneCountInString(nickname)
	if runes < 1 || runes > maxConsumerNicknameRunes {
		return "", false
	}
	if strings.IndexFunc(nickname, unicode.IsControl) >= 0 {
		return "", false
	}
	return nickname, true
}

func writeConsumerIdentityError(c *gin.Context, err error) {
	switch {
	case errors.Is(err, ErrNicknameReviewRequired):
		writeError(c, errx.NewBadRequest(NicknameReviewCustomerMessage))
	case errors.Is(err, ErrNicknameIdentityUnavailable):
		writeError(c, errx.NewBadRequest(NicknameIdentityCustomerMessage))
	case errors.Is(err, ErrNicknameRejected):
		writeError(c, errx.NewBadRequest("nickname was rejected by content security"))
	case errors.Is(err, ErrNicknameModerationUnavailable):
		c.PureJSON(http.StatusServiceUnavailable, response.Body{
			Code:    int(errx.CodeInternal),
			Message: "service unavailable",
		})
	case errors.Is(err, identitypostgres.ErrProfileETagConflict):
		writeError(c, errx.NewConflict("profile changed; refresh and retry"))
	case errors.Is(err, identitypostgres.ErrAvatarObjectRetired):
		// A delayed GC tombstone may have won the filename race before this
		// writer reached the database. The client must upload/retry with a
		// fresh immutable object rather than treating this as a server fault.
		writeError(c, errx.NewConflict("avatar changed; upload again and retry"))
	case errors.Is(err, identitypostgres.ErrPrincipalUnavailable):
		writeError(c, errx.NewForbidden("account is unavailable"))
	default:
		_ = c.Error(err)
		writeError(c, errx.NewInternal("xiangwan consumer identity failed"))
	}
}

func consumerAvatarContentType(name string) string {
	for mediaType, extension := range consumerAvatarExtensions {
		if extension == strings.ToLower(filepath.Ext(name)) {
			return mediaType
		}
	}
	return "application/octet-stream"
}

// ConsumerLegacyAvatarPath returns the Xiangwan compatibility address for a
// platform Auth avatar file. It is only an address: GetLegacyAvatar repeats
// the live Principal, ownership, confirmation, and object checks.
func ConsumerLegacyAvatarPath(principalID, fileID uuid.UUID) string {
	if principalID == uuid.Nil || fileID == uuid.Nil {
		return ""
	}
	return consumerLegacyAvatarPrefix + principalID.String() + "/" + fileID.String()
}

func validLegacyAvatarObject(object *publicobject.Object, fileID uuid.UUID) bool {
	if object == nil || object.Content == nil || object.Closer == nil ||
		fileID == uuid.Nil || object.FileID != fileID || object.Size <= 0 ||
		object.Size > maxLegacyAvatarBytes {
		return false
	}
	mimeType := strings.ToLower(strings.TrimSpace(object.MIME))
	detected := strings.ToLower(strings.TrimSpace(object.DetectedMIME))
	return consumerLegacyAvatarMIMEs[mimeType] && detected == mimeType
}
