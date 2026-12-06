package costs

import (
	"context"
	"errors"
	"path/filepath"
	"strings"
	"testing"

	"github.com/Breee/Wedwise/internal/database"
	"github.com/Breee/Wedwise/internal/sealed"
)

func newStore(t *testing.T) (*Store, func(string) string) {
	t.Helper()
	ctx := context.Background()
	db, err := database.Open(filepath.Join(t.TempDir(), "costs.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if err := database.Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	box, err := sealed.New("costs-test-data-key-with-at-least-32-bytes")
	if err != nil {
		t.Fatal(err)
	}
	raw := func(query string) string {
		var v string
		if err := db.QueryRowContext(ctx, query).Scan(&v); err != nil {
			t.Fatal(err)
		}
		return v
	}
	return NewStore(db, box), raw
}

func TestCostRoundTripAndEncryption(t *testing.T) {
	ctx := context.Background()
	store, raw := newStore(t)

	c, err := store.Create(ctx, Input{Title: "  Saal   Miete ", Category: "location", AmountCents: 250000, Note: "Anzahlung bezahlt"})
	if err != nil {
		t.Fatal(err)
	}
	if c.Title != "Saal Miete" || c.Note != "Anzahlung bezahlt" || c.AmountCents != 250000 {
		t.Fatalf("unexpected cost %+v", c)
	}
	if strings.Contains(raw("SELECT title FROM costs"), "Saal") {
		t.Fatal("title is stored in plain text")
	}
	if strings.Contains(raw("SELECT note FROM costs"), "Anzahlung") {
		t.Fatal("note is stored in plain text")
	}

	updated, err := store.Update(ctx, c.ID, Input{Title: "Saal", Category: "catering", AmountCents: 300000})
	if err != nil {
		t.Fatal(err)
	}
	if updated.Category != "catering" || updated.AmountCents != 300000 || updated.Note != "" {
		t.Fatalf("update did not apply: %+v", updated)
	}

	list, err := store.List(ctx)
	if err != nil || len(list) != 1 {
		t.Fatalf("list = %d, %v", len(list), err)
	}
	if err := store.Delete(ctx, c.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Get(ctx, c.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("get after delete: %v", err)
	}
	if err := store.Delete(ctx, c.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("second delete: %v", err)
	}
}

func TestCostValidation(t *testing.T) {
	ctx := context.Background()
	store, _ := newStore(t)
	bad := []Input{
		{Title: "", Category: "other", AmountCents: 100},
		{Title: "x", Category: "nope", AmountCents: 100},
		{Title: "x", Category: "other", AmountCents: -1},
		{Title: "x", Category: "other", AmountCents: maxAmount + 1},
		{Title: strings.Repeat("a", maxTitleLen+1), Category: "other", AmountCents: 1},
	}
	for _, in := range bad {
		if _, err := store.Create(ctx, in); !errors.Is(err, ErrValidation) {
			t.Errorf("Create(%+v) err = %v, want ErrValidation", in, err)
		}
	}
	if _, err := store.Update(ctx, 999, Input{Title: "x", Category: "other"}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("update missing: %v", err)
	}
}
