package xiangwanruntime

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/pem"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/payment"
	paymentpostgres "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/payment/postgres"
	"github.com/wzyhn/xiangwanai/internal/pkg/logx"
	"github.com/google/uuid"
	"go.uber.org/zap"
	"go.uber.org/zap/zaptest/observer"
)

func TestPaymentCloseWorkerDrainsJobsThenStopsWithContext(t *testing.T) {
	t.Parallel()

	ctx, cancel := context.WithCancel(context.Background())
	processor := &fakePaymentCloseProcessor{}
	processor.process = func() (payment.PaymentCloseJob, bool, error) {
		processor.calls++
		if processor.calls < 3 {
			return payment.PaymentCloseJob{}, true, nil
		}
		cancel()
		return payment.PaymentCloseJob{}, false, nil
	}
	generationGate := &fakeWorkerGenerationGate{}
	schemaGate := &fakePaymentCloseSchemaGate{}
	worker := &PaymentCloseWorker{
		holdExpirer:                &fakeWorkerHoldExpirer{},
		processor:                  processor,
		generationGate:             generationGate,
		schemaGate:                 schemaGate,
		tenantID:                   uuid.New(),
		generationID:               uuid.New(),
		paymentAppID:               "wx1234567890abcdef",
		paymentMerchantID:          "1900000109",
		merchantConfigGenerationID: uuid.New(),
		pollInterval:               time.Hour,
	}
	if err := worker.Run(ctx); err != nil || processor.calls != 3 ||
		generationGate.calls != 1 || schemaGate.calls != 2 {
		t.Fatalf(
			"Run() error=%v processor=%+v generation=%+v schema=%+v",
			err,
			processor,
			generationGate,
			schemaGate,
		)
	}
}

func TestPaymentCloseWorkerReturnsProcessingFailure(t *testing.T) {
	t.Parallel()

	processingError := payment.ErrPaymentCloseMerchantIdentityMismatch
	worker := &PaymentCloseWorker{
		holdExpirer: &fakeWorkerHoldExpirer{},
		processor: &fakePaymentCloseProcessor{
			process: func() (payment.PaymentCloseJob, bool, error) {
				return payment.PaymentCloseJob{}, false, processingError
			},
		},
		generationGate:             &fakeWorkerGenerationGate{},
		schemaGate:                 &fakePaymentCloseSchemaGate{},
		tenantID:                   uuid.New(),
		generationID:               uuid.New(),
		paymentAppID:               "wx1234567890abcdef",
		paymentMerchantID:          "1900000109",
		merchantConfigGenerationID: uuid.New(),
		pollInterval:               time.Second,
	}
	err := worker.Run(context.Background())
	if !errors.Is(err, processingError) ||
		!strings.Contains(err.Error(), "process xiangwan payment close job") {
		t.Fatalf("Run(processing failure) error = %v", err)
	}
}

func TestPaymentCloseWorkerRetriesLeaseLoss(t *testing.T) {
	t.Parallel()

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	processingError := payment.ErrPaymentCloseJobLeaseLost
	processor := &fakePaymentCloseProcessor{}
	processor.process = func() (payment.PaymentCloseJob, bool, error) {
		processor.calls++
		if processor.calls == 1 {
			return payment.PaymentCloseJob{}, false, processingError
		}
		cancel()
		return payment.PaymentCloseJob{}, false, nil
	}
	worker := &PaymentCloseWorker{
		holdExpirer:                &fakeWorkerHoldExpirer{},
		processor:                  processor,
		generationGate:             &fakeWorkerGenerationGate{},
		schemaGate:                 &fakePaymentCloseSchemaGate{},
		tenantID:                   uuid.New(),
		generationID:               uuid.New(),
		paymentAppID:               "wx1234567890abcdef",
		paymentMerchantID:          "1900000109",
		merchantConfigGenerationID: uuid.New(),
		pollInterval:               time.Millisecond,
	}
	if err := worker.Run(ctx); err != nil || processor.calls != 2 {
		t.Fatalf("Run(transient processing failure) error=%v calls=%d", err, processor.calls)
	}
}

func TestPaymentCloseWorkerReadinessFailsBeforeProcessing(t *testing.T) {
	t.Parallel()

	inactive := errors.New("inactive generation")
	processor := &fakePaymentCloseProcessor{}
	worker := &PaymentCloseWorker{
		holdExpirer:                &fakeWorkerHoldExpirer{},
		processor:                  processor,
		generationGate:             &fakeWorkerGenerationGate{err: inactive},
		schemaGate:                 &fakePaymentCloseSchemaGate{},
		tenantID:                   uuid.New(),
		generationID:               uuid.New(),
		paymentAppID:               "wx1234567890abcdef",
		paymentMerchantID:          "1900000109",
		merchantConfigGenerationID: uuid.New(),
		pollInterval:               time.Second,
	}
	if err := worker.Run(context.Background()); !errors.Is(err, inactive) ||
		processor.calls != 0 {
		t.Fatalf("Run(inactive) error=%v processor=%+v", err, processor)
	}
}

func TestNewPaymentCloseProviderLoadsLocalCredentialsWithoutNetwork(t *testing.T) {
	t.Parallel()

	directory := t.TempDir()
	privateKey, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatalf("rsa.GenerateKey() error = %v", err)
	}
	publicKey := &privateKey.PublicKey
	privatePath := filepath.Join(directory, "merchant-private.pem")
	publicPath := filepath.Join(directory, "wechat-public.pem")
	privateDER, err := x509.MarshalPKCS8PrivateKey(privateKey)
	if err != nil {
		t.Fatalf("x509.MarshalPKCS8PrivateKey() error = %v", err)
	}
	if err := os.WriteFile(privatePath, pem.EncodeToMemory(&pem.Block{
		Type:  "PRIVATE KEY",
		Bytes: privateDER,
	}), 0o600); err != nil {
		t.Fatalf("write private key: %v", err)
	}
	publicDER, err := x509.MarshalPKIXPublicKey(publicKey)
	if err != nil {
		t.Fatalf("x509.MarshalPKIXPublicKey() error = %v", err)
	}
	if err := os.WriteFile(publicPath, pem.EncodeToMemory(&pem.Block{
		Type:  "PUBLIC KEY",
		Bytes: publicDER,
	}), 0o600); err != nil {
		t.Fatalf("write public key: %v", err)
	}
	provider, err := newPaymentCloseProvider(context.Background(), PaymentCloseWorkerConfig{
		PaymentMerchantID:       "1900000109",
		WeChatPayCertSerial:     "0123456789ABCDEF",
		WeChatPayPrivateKeyFile: privatePath,
		WeChatPayPublicKeyID:    "PUB_KEY_ID_0123456789ABCDEF",
		WeChatPayPublicKeyFile:  publicPath,
	})
	if err != nil || provider == nil {
		t.Fatalf("newPaymentCloseProvider() = %v, %v", provider, err)
	}
}

func TestNewPaymentCloseProviderFailsClosedForMissingCredentials(t *testing.T) {
	t.Parallel()

	_, err := newPaymentCloseProvider(context.Background(), PaymentCloseWorkerConfig{
		PaymentMerchantID:       "1900000109",
		WeChatPayCertSerial:     "0123456789ABCDEF",
		WeChatPayPrivateKeyFile: filepath.Join(t.TempDir(), "missing-private.pem"),
		WeChatPayPublicKeyID:    "PUB_KEY_ID_0123456789ABCDEF",
		WeChatPayPublicKeyFile:  filepath.Join(t.TempDir(), "missing-public.pem"),
	})
	if !errors.Is(err, ErrInvalidPaymentCloseWorker) {
		t.Fatalf("newPaymentCloseProvider(missing) error = %v", err)
	}
}

func TestPostgresPaymentCloseSchemaGateRequiresMigration774(t *testing.T) {
	t.Parallel()

	var query string
	gate := &postgresPaymentCloseSchemaGate{db: &fakeGenerationExecutor{
		query: func(value string, _ ...any) generationRowScanner {
			query = value
			return fakeGenerationRow{active: true}
		},
	}}
	if err := gate.CheckPaymentCloseSchema(context.Background()); err != nil {
		t.Fatalf("CheckPaymentCloseSchema() error = %v", err)
	}
	if !strings.Contains(query, "public.xiangwan_payment_close_jobs") {
		t.Fatalf("schema query = %q", query)
	}

	gate.db = &fakeGenerationExecutor{
		query: func(string, ...any) generationRowScanner {
			return fakeGenerationRow{}
		},
	}
	if err := gate.CheckPaymentCloseSchema(context.Background()); !errors.Is(err, ErrPaymentCloseWorkerSchemaUnavailable) {
		t.Fatalf("CheckPaymentCloseSchema(missing) error = %v", err)
	}
}

func TestPostgresPaymentCloseSchemaGateRejectsQueuedIdentityMismatch(t *testing.T) {
	t.Parallel()

	var query string
	var args []any
	gate := &postgresPaymentCloseSchemaGate{db: &fakeGenerationExecutor{
		query: func(value string, captured ...any) generationRowScanner {
			query = value
			args = captured
			return fakeGenerationRow{active: true}
		},
	}}
	tenantID := uuid.New()
	if err := gate.CheckPaymentCloseIdentity(
		context.Background(),
		tenantID,
		"wx1234567890abcdef",
		"1900000109",
		uuid.MustParse("00000000-0000-4000-8000-000000000009"),
	); err != nil {
		t.Fatalf("CheckPaymentCloseIdentity() error = %v", err)
	}
	if !strings.Contains(query, "payment_app_id IS DISTINCT FROM $2") ||
		!strings.Contains(query, "payment_merchant_id IS DISTINCT FROM $3") ||
		!strings.Contains(query, "merchant_config_generation_id IS NULL OR merchant_config_generation_id = $4") ||
		!strings.Contains(query, "FROM xiangwan_payment_merchant_config_generations") ||
		!strings.Contains(query, "status IN ('active', 'draining')") {
		t.Fatalf("identity query = %q", query)
	}
	if len(args) != 4 || args[0] != tenantID || args[1] != "wx1234567890abcdef" || args[2] != "1900000109" {
		t.Fatalf("identity args = %#v", args)
	}

	gate.db = &fakeGenerationExecutor{
		query: func(string, ...any) generationRowScanner {
			return fakeGenerationRow{}
		},
	}
	if !errors.Is(gate.CheckPaymentCloseIdentity(
		context.Background(), tenantID, "wx1234567890abcdef", "1900000109",
		uuid.MustParse("00000000-0000-4000-8000-000000000009"),
	), ErrPaymentCloseWorkerIdentityMismatch) {
		t.Fatal("CheckPaymentCloseIdentity(mismatch) did not fail closed")
	}
}

type fakePaymentCloseProcessor struct {
	process func() (payment.PaymentCloseJob, bool, error)
	calls   int
}

func (processor *fakePaymentCloseProcessor) ProcessNext(
	_ context.Context,
	_ uuid.UUID,
	_ uuid.UUID,
) (payment.PaymentCloseJob, bool, error) {
	if processor.process == nil {
		processor.calls++
		return payment.PaymentCloseJob{}, false, nil
	}
	return processor.process()
}

type fakeWorkerGenerationGate struct {
	err   error
	calls int
}

func (gate *fakeWorkerGenerationGate) CheckActiveGeneration(
	_ context.Context,
	_ uuid.UUID,
	_ uuid.UUID,
) error {
	gate.calls++
	return gate.err
}

type fakePaymentCloseSchemaGate struct {
	err   error
	calls int
}

func (gate *fakePaymentCloseSchemaGate) CheckPaymentCloseSchema(
	_ context.Context,
) error {
	gate.calls++
	return gate.err
}

func (gate *fakePaymentCloseSchemaGate) CheckPaymentCloseIdentity(
	_ context.Context,
	_ uuid.UUID,
	_ string,
	_ string,
	_ uuid.UUID,
) error {
	gate.calls++
	return gate.err
}

type fakeWorkerHoldExpirer struct {
	calls         int
	expire        func(int) ([]paymentpostgres.ExpiredCapacityHold, error)
	expireContext func(context.Context, int) ([]paymentpostgres.ExpiredCapacityHold, error)
}

func (expirer *fakeWorkerHoldExpirer) ExpireDue(ctx context.Context, limit int) ([]paymentpostgres.ExpiredCapacityHold, error) {
	expirer.calls++
	if expirer.expireContext != nil {
		return expirer.expireContext(ctx, limit)
	}
	if expirer.expire != nil {
		return expirer.expire(limit)
	}
	return nil, nil
}

func TestPaymentCloseWorkerExpiresHoldsBeforeCloseReconciliation(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	expirer := &fakeWorkerHoldExpirer{}
	expirer.expire = func(limit int) ([]paymentpostgres.ExpiredCapacityHold, error) {
		if limit != paymentCloseHoldExpiryBatch {
			t.Fatalf("unbounded expiry batch: %d", limit)
		}
		if expirer.calls == 1 {
			return nil, paymentpostgres.ErrCapacityHoldExpiryTransaction
		}
		return []paymentpostgres.ExpiredCapacityHold{{}}, nil
	}
	processor := &fakePaymentCloseProcessor{}
	processor.process = func() (payment.PaymentCloseJob, bool, error) {
		processor.calls++
		if expirer.calls != processor.calls {
			t.Fatalf("expiry did not precede provider reconciliation")
		}
		if processor.calls == 2 {
			cancel()
		}
		return payment.PaymentCloseJob{}, false, nil
	}
	worker := &PaymentCloseWorker{processor: processor, holdExpirer: expirer,
		generationGate: &fakeWorkerGenerationGate{}, schemaGate: &fakePaymentCloseSchemaGate{},
		tenantID: uuid.New(), generationID: uuid.New(), paymentAppID: "wx1234567890abcdef",
		paymentMerchantID: "1900000109", merchantConfigGenerationID: uuid.New(), pollInterval: time.Millisecond}
	if err := worker.Run(ctx); err != nil || expirer.calls != 2 || processor.calls != 2 {
		t.Fatalf("expiry retry/drain: %v calls %d/%d", err, expirer.calls, processor.calls)
	}
}

func TestPaymentCloseWorkerRejectsRetiredHoldExpiryBeforeProviderWork(t *testing.T) {
	expirer := &fakeWorkerHoldExpirer{expire: func(int) ([]paymentpostgres.ExpiredCapacityHold, error) {
		return nil, paymentpostgres.ErrPaidRegistrationGenerationInactive
	}}
	processor := &fakePaymentCloseProcessor{}
	worker := &PaymentCloseWorker{processor: processor, holdExpirer: expirer,
		generationGate: &fakeWorkerGenerationGate{}, schemaGate: &fakePaymentCloseSchemaGate{},
		tenantID: uuid.New(), generationID: uuid.New(), paymentAppID: "wx1234567890abcdef",
		paymentMerchantID: "1900000109", merchantConfigGenerationID: uuid.New(), pollInterval: time.Millisecond}
	err := worker.Run(context.Background())
	if !errors.Is(err, paymentpostgres.ErrPaidRegistrationGenerationInactive) || processor.calls != 0 {
		t.Fatalf("retired expiry reached provider: %v %d", err, processor.calls)
	}
	worker.holdExpirer = nil
	if err := worker.Run(context.Background()); !errors.Is(err, ErrInvalidPaymentCloseWorker) {
		t.Fatalf("missing expiry accepted: %v", err)
	}
}

func TestPaymentCloseWorkerReconcilesBetweenPersistentExpiryBatches(t *testing.T) {
	for _, conflict := range []bool{false, true} {
		t.Run(fmt.Sprint("conflict=", conflict), func(t *testing.T) {
			ctx, cancel := context.WithTimeout(context.Background(), time.Second)
			defer cancel()
			var sequence []string
			expirer := &fakeWorkerHoldExpirer{expire: func(limit int) ([]paymentpostgres.ExpiredCapacityHold, error) {
				sequence = append(sequence, "expiry")
				if limit != paymentCloseHoldExpiryBatch {
					t.Fatalf("unbounded batch: %d", limit)
				}
				batch := make([]paymentpostgres.ExpiredCapacityHold, limit)
				if conflict {
					return batch[:1], paymentpostgres.ErrCapacityHoldExpiryTransaction
				}
				return batch, nil
			}}
			processor := &fakePaymentCloseProcessor{}
			processor.process = func() (payment.PaymentCloseJob, bool, error) {
				processor.calls++
				sequence = append(sequence, "close")
				if processor.calls == 3 {
					cancel()
				}
				return payment.PaymentCloseJob{}, true, nil
			}
			worker := &PaymentCloseWorker{processor: processor, holdExpirer: expirer,
				generationGate: &fakeWorkerGenerationGate{}, schemaGate: &fakePaymentCloseSchemaGate{}, tenantID: uuid.New(), generationID: uuid.New(),
				paymentAppID: "wx1234567890abcdef", paymentMerchantID: "1900000109", merchantConfigGenerationID: uuid.New(), pollInterval: time.Millisecond}
			if err := worker.Run(ctx); err != nil {
				t.Fatal(err)
			}
			want := []string{"expiry", "close", "expiry", "close", "expiry", "close"}
			if !reflect.DeepEqual(sequence, want) {
				t.Fatalf("expiry starved close reconciliation: %v", sequence)
			}
		})
	}
}

func TestPaymentCloseWorkerBoundsExpiryWaitAndKeepsProviderTurn(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	var expiryContexts []context.Context
	expirer := &fakeWorkerHoldExpirer{expireContext: func(expiryCtx context.Context, limit int) ([]paymentpostgres.ExpiredCapacityHold, error) {
		expiryContexts = append(expiryContexts, expiryCtx)
		deadline, ok := expiryCtx.Deadline()
		if !ok || time.Until(deadline) > paymentCloseHoldExpiryTimeout || time.Until(deadline) <= 0 {
			t.Fatal("expiry lock wait has no bounded deadline")
		}
		return nil, context.DeadlineExceeded
	}}
	processor := &fakePaymentCloseProcessor{process: func() (payment.PaymentCloseJob, bool, error) {
		if len(expiryContexts) != 1 || !errors.Is(expiryContexts[0].Err(), context.Canceled) {
			t.Fatal("expiry context was not released before provider work")
		}
		if ctx.Err() != nil {
			t.Fatal("expiry timeout cancelled the provider context")
		}
		cancel()
		return payment.PaymentCloseJob{}, true, nil
	}}
	worker := &PaymentCloseWorker{processor: processor, holdExpirer: expirer,
		generationGate: &fakeWorkerGenerationGate{}, schemaGate: &fakePaymentCloseSchemaGate{}, tenantID: uuid.New(), generationID: uuid.New(),
		paymentAppID: "wx1234567890abcdef", paymentMerchantID: "1900000109", merchantConfigGenerationID: uuid.New(), pollInterval: time.Millisecond}
	if err := worker.Run(ctx); err != nil {
		t.Fatal(err)
	}
}

func TestPaymentCloseWorkerStopsBeforeProviderWhenCancelledDuringExpiry(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	expirer := &fakeWorkerHoldExpirer{expire: func(int) ([]paymentpostgres.ExpiredCapacityHold, error) { cancel(); return nil, nil }}
	processor := &fakePaymentCloseProcessor{}
	worker := &PaymentCloseWorker{processor: processor, holdExpirer: expirer,
		generationGate: &fakeWorkerGenerationGate{}, schemaGate: &fakePaymentCloseSchemaGate{}, tenantID: uuid.New(), generationID: uuid.New(),
		paymentAppID: "wx1234567890abcdef", paymentMerchantID: "1900000109", merchantConfigGenerationID: uuid.New(), pollInterval: time.Millisecond}
	if err := worker.Run(ctx); err != nil || processor.calls != 0 {
		t.Fatalf("shutdown dispatched provider work: %v calls=%d", err, processor.calls)
	}
}

func TestPaymentCloseWorkerLogsPersistedOutcomesWithoutRawPaymentData(t *testing.T) {
	t.Parallel()
	core, entries := observer.New(zap.InfoLevel)
	ctx, cancel := context.WithCancel(logx.WithContext(context.Background(), zap.New(core)))
	defer cancel()
	tradeState := payment.ProviderTradeStateNotPay
	requestID := "WX-REQUEST-1"
	unsafeCode := "raw detail with payer information"
	job := payment.PaymentCloseJob{ID: uuid.New(), OrderID: uuid.New(),
		JobStatus: payment.PaymentCloseJobStatusCompleted, AttemptCount: 2,
		Resolution: payment.PaymentCloseResolutionProviderClosed, LastTradeState: &tradeState,
		LastProviderRequestID: &requestID, LastErrorCode: &unsafeCode, OutTradeNo: "private-merchant-order"}
	worker := &PaymentCloseWorker{
		holdExpirer: &fakeWorkerHoldExpirer{}, generationGate: &fakeWorkerGenerationGate{},
		schemaGate: &fakePaymentCloseSchemaGate{}, tenantID: uuid.New(), generationID: uuid.New(),
		paymentAppID: "wx1234567890abcdef", paymentMerchantID: "1900000109",
		merchantConfigGenerationID: uuid.New(), pollInterval: time.Hour,
		processor: &fakePaymentCloseProcessor{
			process: func() (payment.PaymentCloseJob, bool, error) {
				cancel()
				return job, true, nil
			},
		},
	}
	if err := worker.Run(ctx); err != nil {
		t.Fatal(err)
	}
	logged := entries.FilterMessage("xiangwan payment close result").All()
	if len(logged) != 1 {
		t.Fatalf("expected one durable outcome log, got %d", len(logged))
	}
	fields := logged[0].ContextMap()
	if fields["order_id"] != job.OrderID.String() || fields["job_id"] != job.ID.String() ||
		fields["resolution"] != "provider_closed" || fields["provider_request_id"] != requestID ||
		fields["trade_state"] != "NOTPAY" || fields["error_code"] != nil || fields["out_trade_no"] != nil {
		t.Fatalf("unexpected fields: %+v", fields)
	}
}
