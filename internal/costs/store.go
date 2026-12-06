// Package costs tracks what the wedding costs, grouped by category.
package costs

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/Breee/Wedwise/internal/sealed"
)

// ErrNotFound is returned when no matching cost exists.
var ErrNotFound = errors.New("cost not found")

// ErrValidation is returned when input validation fails.
var ErrValidation = errors.New("invalid cost data")

// Categories are the defaults the planner starts with, in display order.
var Categories = []string{
	"location", "catering", "drinks", "music", "photo", "flowers", "attire",
	"rings", "invitations", "transport", "accommodation", "gifts", "other",
}

const (
	maxTitleLen = 200
	maxNoteLen  = 1000
	maxAmount   = 10_000_000_00 // 10 million euros, in cents
)

// Cost is one planned or paid expense.
type Cost struct {
	ID          int64     `json:"id"`
	Title       string    `json:"title"`
	Category    string    `json:"category"`
	AmountCents int64     `json:"amountCents"`
	Note        string    `json:"note"`
	CreatedAt   time.Time `json:"createdAt"`
	UpdatedAt   time.Time `json:"updatedAt"`
}

// Input is the editable part of a cost.
type Input struct {
	Title       string `json:"title"`
	Category    string `json:"category"`
	AmountCents int64  `json:"amountCents"`
	Note        string `json:"note"`
}

// Store persists costs in SQLite.
type Store struct {
	db  *sql.DB
	box *sealed.Box
}

// NewStore creates a cost store backed by db.
func NewStore(db *sql.DB, box *sealed.Box) *Store {
	return &Store{db: db, box: box}
}

// SealedColumns lists the cost data that is encrypted at rest.
var SealedColumns = []sealed.Columns{
	{Table: "costs", Columns: []string{"title", "note"}},
}

func (in *Input) normalize() error {
	in.Title = strings.Join(strings.Fields(in.Title), " ")
	in.Note = strings.TrimSpace(in.Note)
	if in.Title == "" {
		return fmt.Errorf("%w: title is required", ErrValidation)
	}
	if len([]rune(in.Title)) > maxTitleLen {
		return fmt.Errorf("%w: title must be at most %d characters", ErrValidation, maxTitleLen)
	}
	if len([]rune(in.Note)) > maxNoteLen {
		return fmt.Errorf("%w: note must be at most %d characters", ErrValidation, maxNoteLen)
	}
	if !slices.Contains(Categories, in.Category) {
		return fmt.Errorf("%w: unknown category", ErrValidation)
	}
	if in.AmountCents < 0 || in.AmountCents > maxAmount {
		return fmt.Errorf("%w: amount is out of range", ErrValidation)
	}
	return nil
}

const columns = `id, title, category, amount_cents, note, created_at, updated_at`

// List returns all costs, oldest first.
func (s *Store) List(ctx context.Context) ([]Cost, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+columns+` FROM costs ORDER BY category, id`)
	if err != nil {
		return nil, fmt.Errorf("list costs: %w", err)
	}
	defer rows.Close()
	var out []Cost
	for rows.Next() {
		c, err := s.scan(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate costs: %w", err)
	}
	return out, nil
}

// Create stores a new cost.
func (s *Store) Create(ctx context.Context, in Input) (Cost, error) {
	if err := in.normalize(); err != nil {
		return Cost{}, err
	}
	title, err := s.box.Seal(in.Title)
	if err != nil {
		return Cost{}, fmt.Errorf("seal cost: %w", err)
	}
	note, err := s.box.Seal(in.Note)
	if err != nil {
		return Cost{}, fmt.Errorf("seal cost: %w", err)
	}
	res, err := s.db.ExecContext(ctx,
		`INSERT INTO costs (title, category, amount_cents, note) VALUES (?, ?, ?, ?)`,
		title, in.Category, in.AmountCents, note)
	if err != nil {
		return Cost{}, fmt.Errorf("insert cost: %w", err)
	}
	id, err := res.LastInsertId()
	if err != nil {
		return Cost{}, fmt.Errorf("cost id: %w", err)
	}
	return s.Get(ctx, id)
}

// Update replaces the editable fields of a cost.
func (s *Store) Update(ctx context.Context, id int64, in Input) (Cost, error) {
	if err := in.normalize(); err != nil {
		return Cost{}, err
	}
	title, err := s.box.Seal(in.Title)
	if err != nil {
		return Cost{}, fmt.Errorf("seal cost: %w", err)
	}
	note, err := s.box.Seal(in.Note)
	if err != nil {
		return Cost{}, fmt.Errorf("seal cost: %w", err)
	}
	res, err := s.db.ExecContext(ctx,
		`UPDATE costs SET title = ?, category = ?, amount_cents = ?, note = ?, updated_at = ? WHERE id = ?`,
		title, in.Category, in.AmountCents, note, time.Now().UTC(), id)
	if err != nil {
		return Cost{}, fmt.Errorf("update cost: %w", err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return Cost{}, ErrNotFound
	}
	return s.Get(ctx, id)
}

// Delete removes a cost.
func (s *Store) Delete(ctx context.Context, id int64) error {
	res, err := s.db.ExecContext(ctx, `DELETE FROM costs WHERE id = ?`, id)
	if err != nil {
		return fmt.Errorf("delete cost: %w", err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}

// Get returns one cost.
func (s *Store) Get(ctx context.Context, id int64) (Cost, error) {
	c, err := s.scan(s.db.QueryRowContext(ctx, `SELECT `+columns+` FROM costs WHERE id = ?`, id))
	if errors.Is(err, sql.ErrNoRows) {
		return Cost{}, ErrNotFound
	}
	return c, err
}

type scanner interface {
	Scan(dest ...any) error
}

func (s *Store) scan(row scanner) (Cost, error) {
	var c Cost
	var title, note string
	if err := row.Scan(&c.ID, &title, &c.Category, &c.AmountCents, &note, &c.CreatedAt, &c.UpdatedAt); err != nil {
		return Cost{}, err
	}
	var err error
	if c.Title, err = s.box.Open(title); err != nil {
		return Cost{}, fmt.Errorf("open cost title: %w", err)
	}
	if c.Note, err = s.box.Open(note); err != nil {
		return Cost{}, fmt.Errorf("open cost note: %w", err)
	}
	return c, nil
}
