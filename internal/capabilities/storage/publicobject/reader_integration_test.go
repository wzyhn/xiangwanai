//go:build integration

package publicobject

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/google/uuid"
	_ "github.com/jackc/pgx/v5/stdlib"
)

// The temporary table belongs to this connection, shadows public.files and
// disappears on close. No product migrations or persistent rows are required.
func TestLocalReaderRejectsReservedMediaMarkersPG(t *testing.T) {
	dsn := os.Getenv("WECONQ_TEST_POSTGRES_DSN")
	if dsn == "" {
		t.Skip("WECONQ_TEST_POSTGRES_DSN is required for isolated PostgreSQL")
	}
	db, err := sql.Open("pgx", dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	_, err = db.ExecContext(ctx, `CREATE TEMP TABLE files (
id uuid PRIMARY KEY, file_key text, mime text, size bigint, status text,
delete_after timestamptz, expired_at timestamptz, metadata jsonb
)`)
	if err != nil {
		t.Fatal(err)
	}
	root := t.TempDir()
	data := []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}
	if err := os.WriteFile(filepath.Join(root, "image.png"), data, 0o600); err != nil {
		t.Fatal(err)
	}
	id := uuid.New()
	if _, err = db.ExecContext(ctx, `INSERT INTO pg_temp.files(id,file_key,mime,size,status,metadata) VALUES($1,'image.png','image/png',$2,'confirmed','{}')`, id, len(data)); err != nil {
		t.Fatal(err)
	}
	reader, err := NewLocalReader(db, root)
	if err != nil {
		t.Fatal(err)
	}
	check := func(t *testing.T, metadata string, deny bool) {
		t.Helper()
		if _, err := db.ExecContext(ctx, `UPDATE pg_temp.files SET metadata=$1::jsonb WHERE id=$2`, metadata, id); err != nil {
			t.Fatal(err)
		}
		object, err := reader.OpenConfirmedObject(ctx, id)
		if object != nil {
			defer object.Close()
		}
		if deny {
			if !errors.Is(err, ErrObjectNotFound) || object != nil {
				t.Errorf("reserved record %s returned object=%v, error=%v", metadata, object != nil, err)
			}
		} else if err != nil || object == nil {
			t.Errorf("ordinary record %s unavailable: %v", metadata, err)
		}
	}
	for _, metadata := range []string{`{}`, `{"other":true}`, `null`} {
		check(t, metadata, false)
	}
	for _, key := range []string{"platform_chaiquan_library_media", "platform_chaiquan_library_media_pin"} {
		for _, value := range []string{"true", "false", "null", "1", `"invalid"`, "{}"} {
			t.Run(key+"/"+value, func(t *testing.T) { check(t, fmt.Sprintf(`{%q:%s}`, key, value), true) })
		}
	}
	check(t, `{"platform_chaiquan_library_media_pin":true,"platform_private_evidence":1}`, true)
}
