package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

func TestManifestRejectsMutationAndUnregisteredFile(t *testing.T) {
	dir := t.TempDir()
	sql := []byte("CREATE TABLE example(id INTEGER);")
	name := "001_example.up.sql"
	_ = os.WriteFile(filepath.Join(dir, name), sql, 0600)
	sum := sha256.Sum256(sql)
	raw, _ := json.Marshal(manifest{1, map[string]string{name: hex.EncodeToString(sum[:])}})
	_ = os.WriteFile(filepath.Join(dir, "manifest.json"), raw, 0600)
	if _, err := load(dir); err != nil {
		t.Fatal(err)
	}
	_ = os.WriteFile(filepath.Join(dir, name), []byte("SELECT 1;"), 0600)
	if _, err := load(dir); err == nil {
		t.Fatal("mutation accepted")
	}
	_ = os.WriteFile(filepath.Join(dir, name), sql, 0600)
	_ = os.WriteFile(filepath.Join(dir, "002_unregistered.up.sql"), sql, 0600)
	if _, err := load(dir); err == nil {
		t.Fatal("unregistered file accepted")
	}
}

func TestPostgresFreshReplayAndRollback(t *testing.T) {
	dsn := os.Getenv("XIANGWAN_TEST_DATABASE_DSN")
	if dsn == "" {
		t.Skip("isolated PostgreSQL DSN not supplied")
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	config, err := pgx.ParseConfig(dsn)
	if err != nil {
		t.Fatal(err)
	}
	admin, err := pgx.ConnectConfig(ctx, config)
	if err != nil {
		t.Fatal(err)
	}
	defer admin.Close(context.Background())
	// Registered migrations reference public explicitly. Give them their own
	// database so both qualified and unqualified statements stay in the fixture.
	database := "xiangwan_migration_test_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	quoted := pgx.Identifier{database}.Sanitize()
	if _, err := admin.Exec(ctx, "CREATE DATABASE "+quoted+" TEMPLATE template0"); err != nil {
		t.Fatalf("create disposable database (test login requires CREATEDB): %v", err)
	}
	defer func() {
		cleanup, stop := context.WithTimeout(context.Background(), 10*time.Second)
		defer stop()
		if _, err := admin.Exec(cleanup, "DROP DATABASE "+quoted); err != nil {
			t.Error(err)
		}
	}()
	scratch := config.Copy()
	scratch.Database = database
	scratch.RuntimeParams["search_path"] = "public"
	conn, err := pgx.ConnectConfig(ctx, scratch)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close(context.Background())
	files, err := load("../../deploy/sql")
	if err != nil {
		t.Fatal(err)
	}
	first, err := apply(ctx, conn, files)
	if err != nil {
		t.Fatal(err)
	}
	if first != len(files) {
		t.Fatalf("applied %d/%d", first, len(files))
	}
	repeat, err := apply(ctx, conn, files)
	if err != nil || repeat != 0 {
		t.Fatalf("replay=%d err=%v", repeat, err)
	}
	bad := migration{"999_test_failure.up.sql", "CREATE TABLE rollback_probe(id INT); SELECT * FROM missing_table;", "test"}
	if _, err = apply(ctx, conn, []migration{bad}); err == nil {
		t.Fatal("failed statement accepted")
	}
	var exists bool
	if err = conn.QueryRow(ctx, "SELECT pg_catalog.to_regclass('public.rollback_probe') IS NOT NULL").Scan(&exists); err != nil || exists {
		t.Fatalf("partial DDL survived: %v %v", exists, err)
	}
	if err = conn.QueryRow(ctx, "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE name=$1)", bad.name).Scan(&exists); err != nil || exists {
		t.Fatalf("failed migration recorded: %v %v", exists, err)
	}
}
