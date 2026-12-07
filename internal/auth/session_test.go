package auth

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"github.com/Breee/Wedwise/internal/database"
)

func TestGuestAndStaffSessionLifetimes(t *testing.T) {
	ctx := context.Background()
	db, err := database.Open(filepath.Join(t.TempDir(), "s.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if err := database.Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExecContext(ctx, "PRAGMA foreign_keys = OFF"); err != nil {
		t.Fatal(err)
	}
	store := NewSessionStore(db)
	now := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	store.now = func() time.Time { return now }

	staff, err := store.create(ctx, 1, "ua", time.Time{}, false)
	if err != nil {
		t.Fatal(err)
	}
	guest, err := store.create(ctx, 2, "ua", time.Time{}, true)
	if err != nil {
		t.Fatal(err)
	}
	if got := guest.ExpiresAt.Sub(now); got != GuestSessionDuration {
		t.Fatalf("guest lifetime %v", got)
	}
	if got := staff.ExpiresAt.Sub(now); got != SessionDuration {
		t.Fatalf("staff lifetime %v", got)
	}

	// After three idle hours the staff session ends, the guest session lives.
	now = now.Add(3 * time.Hour)
	if err := store.DeleteExpired(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Get(ctx, staff.ID); err != ErrSessionNotFound {
		t.Fatalf("staff session after idle: %v", err)
	}
	if _, err := store.Get(ctx, guest.ID); err != nil {
		t.Fatalf("guest session after idle: %v", err)
	}

	// After 200 unused days the guest is still signed in; after a year not.
	now = now.Add(200 * 24 * time.Hour)
	if err := store.DeleteExpired(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Get(ctx, guest.ID); err != nil {
		t.Fatalf("guest session after 200 days: %v", err)
	}
	now = now.Add(200 * 24 * time.Hour)
	if _, err := store.Get(ctx, guest.ID); err != ErrSessionNotFound {
		t.Fatalf("guest session after a year: %v", err)
	}
}
