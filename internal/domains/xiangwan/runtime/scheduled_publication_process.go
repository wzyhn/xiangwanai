package xiangwanruntime

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/admin"
	adminpostgres "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/admin/postgres"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

var ErrInvalidScheduledPublicationWorker = errors.New("invalid xiangwan scheduled publication worker")

type ScheduledPublicationProcess struct {
	database    *sql.DB
	catalog     *adminpostgres.Catalog
	worker      ScheduledPublicationWorker
	poll        time.Duration
	checkSchema func(context.Context) error
}

func NewScheduledPublicationProcess(
	ctx context.Context,
	config ScheduledPublicationWorkerConfig,
) (*ScheduledPublicationProcess, error) {
	if ctx == nil || strings.TrimSpace(config.DatabaseDSN) == "" ||
		config.TenantID == uuid.Nil || config.GenerationID == uuid.Nil {
		return nil, ErrInvalidScheduledPublicationWorker
	}
	if _, err := pgx.ParseConfig(config.DatabaseDSN); err != nil {
		return nil, ErrDatabaseConfiguration
	}
	database, err := sql.Open("pgx", config.DatabaseDSN)
	if err != nil {
		return nil, ErrDatabaseConfiguration
	}
	database.SetMaxOpenConns(4)
	database.SetMaxIdleConns(2)
	authorizer, err := adminpostgres.NewGrantAuthorizer(config.TenantID)
	if err != nil {
		_ = database.Close()
		return nil, err
	}
	catalog, err := adminpostgres.NewCatalog(database, config.TenantID, config.GenerationID, authorizer)
	if err != nil {
		_ = database.Close()
		return nil, err
	}
	poll := config.PollInterval
	if poll <= 0 {
		poll = time.Second
	}
	gate := NewPostgresGenerationGate(database)
	return &ScheduledPublicationProcess{
		database: database, catalog: catalog,
		worker: ScheduledPublicationWorker{
			DB: database, TenantID: config.TenantID,
			GenerationID: config.GenerationID,
			GenerationOK: func(ctx context.Context) error {
				return gate.CheckActiveGeneration(ctx, config.TenantID, config.GenerationID)
			},
		},
		poll: poll,
		checkSchema: func(ctx context.Context) error {
			// Resolve the columns and SELECT permission without reading a task,
			// acquiring a lease, or changing a publication fact.
			var unused bool
			if err := database.QueryRowContext(ctx, `
SELECT EXISTS (
    SELECT id, tenant_id, instance_id, actor_id, identity_link_id,
           expected_instance_version, scheduled_at, next_attempt_at, status,
           attempt_count, lease_token, lease_expires_at, last_error,
           completed_at, version, updated_at
    FROM xiangwan_scheduled_publications
    WHERE FALSE
)`).Scan(&unused); err != nil {
				return fmt.Errorf("check xiangwan scheduled publication schema: %w", err)
			}
			return nil
		},
	}, nil
}

func CheckScheduledPublicationWorkerReady(ctx context.Context, config ScheduledPublicationWorkerConfig) error {
	process, err := NewScheduledPublicationProcess(ctx, config)
	if err != nil {
		return err
	}
	defer func() { _ = process.Close() }()
	return process.Ready(ctx)
}

// Ready is observation only: it must never call RunOnce or PublishInstance.
func (process *ScheduledPublicationProcess) Ready(ctx context.Context) error {
	if process == nil || ctx == nil || process.worker.GenerationOK == nil || process.checkSchema == nil {
		return ErrInvalidScheduledPublicationWorker
	}
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	if err := process.worker.GenerationOK(ctx); err != nil {
		return err
	}
	return process.checkSchema(ctx)
}

func (process *ScheduledPublicationProcess) Close() error {
	if process == nil || process.database == nil {
		return nil
	}
	return process.database.Close()
}

func (process *ScheduledPublicationProcess) Run(ctx context.Context) error {
	if process == nil || process.catalog == nil || process.poll <= 0 || ctx == nil {
		return ErrInvalidScheduledPublicationWorker
	}
	for ctx.Err() == nil {
		_, err := process.worker.RunOnce(ctx, func(ctx context.Context, task ScheduledPublicationTask) error {
			return PublishScheduledPublication(ctx, task, func(ctx context.Context, command xiangwanadmin.PublishInstanceCommand) error {
				_, err := process.catalog.PublishInstance(ctx, command)
				return err
			})
		})
		if err != nil && ctx.Err() == nil {
			select {
			case <-ctx.Done():
			case <-time.After(process.poll):
			}
			continue
		}
		if err == nil {
			select {
			case <-ctx.Done():
			case <-time.After(process.poll):
			}
		}
	}
	return nil
}
