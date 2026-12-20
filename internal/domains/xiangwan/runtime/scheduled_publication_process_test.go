package xiangwanruntime

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
)

func TestScheduledPublicationReadyOnlyObservesGenerationAndSchema(t *testing.T) {
	for _, failGeneration := range []bool{false, true} {
		generationCalls, schemaCalls := 0, 0
		process := &ScheduledPublicationProcess{
			worker: ScheduledPublicationWorker{GenerationOK: func(ctx context.Context) error {
				generationCalls++
				deadline, ok := ctx.Deadline()
				if !ok || time.Until(deadline) > 3*time.Second {
					t.Fatal("readiness has no bounded database observation")
				}
				if failGeneration {
					return ErrGenerationInactive
				}
				return nil
			}},
			checkSchema: func(context.Context) error { schemaCalls++; return nil },
		}
		// No database/catalog/lease callback is provided: readiness must not
		// publish, claim a task, or invoke the process loop.
		err := process.Ready(context.Background())
		if generationCalls != 1 || (failGeneration && (!errors.Is(err, ErrGenerationInactive) || schemaCalls != 0)) ||
			(!failGeneration && (err != nil || schemaCalls != 1)) {
			t.Fatalf("ready = %v; generation=%d schema=%d", err, generationCalls, schemaCalls)
		}
		if !errors.Is(process.Ready(nil), ErrInvalidScheduledPublicationWorker) { //nolint:staticcheck // Deliberately exercise the nil-context rejection boundary.
			t.Fatal("nil context accepted")
		}
	}
}

func TestScheduledPublicationReadyPropagatesSchemaFailure(t *testing.T) {
	want := errors.New("synthetic missing scheduled schema")
	process := &ScheduledPublicationProcess{
		worker:      ScheduledPublicationWorker{GenerationOK: func(context.Context) error { return nil }},
		checkSchema: func(context.Context) error { return want },
	}
	if !errors.Is(process.Ready(context.Background()), want) {
		t.Fatal("schema failure masked")
	}
	if err := (*ScheduledPublicationProcess)(nil).Ready(context.Background()); !errors.Is(err, ErrInvalidScheduledPublicationWorker) {
		t.Fatal("nil process accepted")
	}
}

func TestScheduledPublicationConfigCannotUseFallbackDatabaseOrLeakInvalidDSN(t *testing.T) {
	values := map[string]string{ScheduledPublicationDatabaseDSNEnv: "postgres://worker:synthetic@db/xiangwan", TenantIDEnv: uuid.NewString(), GenerationIDEnv: uuid.NewString()}
	for _, missing := range []string{ScheduledPublicationDatabaseDSNEnv, TenantIDEnv, GenerationIDEnv} {
		_, err := LoadScheduledPublicationWorkerConfig(func(key string) (string, bool) {
			if key == "DATABASE_DSN" || key == "JWT_SIGNING_KEY" {
				t.Fatalf("unrelated credential requested: %s", key)
			}
			if key == missing {
				return "", false
			}
			value, ok := values[key]
			return value, ok
		})
		if err == nil {
			t.Fatalf("missing %s accepted", missing)
		}
	}
	_, err := NewScheduledPublicationProcess(context.Background(), ScheduledPublicationWorkerConfig{
		DatabaseDSN: "postgres://worker:fake@%invalid", TenantID: uuid.New(), GenerationID: uuid.New(),
	})
	if !errors.Is(err, ErrDatabaseConfiguration) || strings.Contains(err.Error(), "fake") {
		t.Fatalf("invalid DSN was not safely rejected: %v", err)
	}
}
