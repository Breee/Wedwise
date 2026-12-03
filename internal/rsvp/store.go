package rsvp

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/Breee/Wedwise/internal/contributions"
	"github.com/Breee/Wedwise/internal/sealed"
	"github.com/Breee/Wedwise/internal/tokens"
)

// ErrNotFound is returned when no response matches.
var ErrNotFound = errors.New("response not found")

// ErrValidation is returned when input validation fails.
var ErrValidation = errors.New("invalid rsvp data")

// ErrLinkFull is returned when the invite link has reached its response limit.
var ErrLinkFull = errors.New("invite link is full")

const (
	maxShortLen   = 200
	maxChildAge   = 17
	maxMessageLen = 4000
)

// Store persists responses and attendees in SQLite.
type Store struct {
	db            *sql.DB
	contributions *contributions.Store
	vault         *tokens.Vault
	box           *sealed.Box
}

// NewStore creates a response store backed by db. Edit tokens are stored
// hashed, with a copy encrypted by vault for staff who help guests.
func NewStore(db *sql.DB, contributionStore *contributions.Store, vault *tokens.Vault, box *sealed.Box) *Store {
	return &Store{db: db, contributions: contributionStore, vault: vault, box: box}
}

// SealedColumns lists the response data that is encrypted at rest.
var SealedColumns = []sealed.Columns{
	{Table: "responses", Columns: []string{"email", "phone", "message"}},
	{Table: "response_attendees", Columns: []string{"age", "allergies"}},
}

// ProtectTokens converts edit tokens that are still stored in plain text.
func (s *Store) ProtectTokens(ctx context.Context) error {
	return tokens.Protect(ctx, s.db, s.vault, "responses", "edit_token_hash", "edit_token_enc")
}

// AttendeeInput describes a single attendee of a submission.
type AttendeeInput struct {
	Name      string
	IsChild   bool
	Age       int
	PhotoOK   bool
	Diet      string
	Allergies string
}

// SubmitParams describes a submission of the RSVP form.
type SubmitParams struct {
	ContactName  string
	Email        string
	Phone        string
	Status       string
	Message      string
	MusicGenres  string
	MusicSong    string
	Attendees    []AttendeeInput
	Contribution *contributions.Input
}

func (p *SubmitParams) normalize() error {
	p.ContactName = strings.TrimSpace(p.ContactName)
	p.Email = strings.TrimSpace(p.Email)
	p.Phone = strings.TrimSpace(p.Phone)
	p.Status = strings.TrimSpace(strings.ToLower(p.Status))
	p.Message = strings.TrimSpace(p.Message)
	p.MusicGenres = strings.TrimSpace(p.MusicGenres)
	p.MusicSong = strings.TrimSpace(p.MusicSong)

	if p.ContactName == "" {
		return fmt.Errorf("%w: contactName must not be empty", ErrValidation)
	}
	if len(p.ContactName) > maxShortLen || len(p.Email) > maxShortLen || len(p.Phone) > maxShortLen {
		return fmt.Errorf("%w: contact details are too long", ErrValidation)
	}
	if p.Email != "" && (!strings.Contains(p.Email, "@") || strings.ContainsAny(p.Email, " \t\r\n")) {
		return fmt.Errorf("%w: email is not valid", ErrValidation)
	}
	if !IsValidStatus(p.Status) {
		return fmt.Errorf("%w: status must be one of %s", ErrValidation, strings.Join(ValidStatuses(), ", "))
	}
	if len(p.MusicGenres) > maxMessageLen || len(p.MusicSong) > maxShortLen {
		return fmt.Errorf("%w: music wish is too long", ErrValidation)
	}
	if len(p.Message) > maxMessageLen {
		return fmt.Errorf("%w: message is too long", ErrValidation)
	}

	if p.Status == StatusNo {
		p.Attendees = nil
		p.Contribution = nil
		return nil
	}
	if len(p.Attendees) == 0 {
		return fmt.Errorf("%w: at least one attendee is required", ErrValidation)
	}
	if len(p.Attendees) > MaxAttendees {
		return fmt.Errorf("%w: at most %d attendees are allowed", ErrValidation, MaxAttendees)
	}
	for i := range p.Attendees {
		attendee := &p.Attendees[i]
		attendee.Name = strings.TrimSpace(attendee.Name)
		attendee.Diet = strings.TrimSpace(strings.ToLower(attendee.Diet))
		attendee.Allergies = strings.TrimSpace(attendee.Allergies)
		if attendee.Name == "" {
			return fmt.Errorf("%w: every attendee needs a name", ErrValidation)
		}
		if len(attendee.Name) > maxShortLen || len(attendee.Allergies) > maxMessageLen {
			return fmt.Errorf("%w: attendee details are too long", ErrValidation)
		}
		if !attendee.IsChild {
			attendee.Age = 0
			attendee.PhotoOK = true
		}
		if attendee.Age < 0 || attendee.Age > maxChildAge {
			return fmt.Errorf("%w: child age must be between 0 and %d", ErrValidation, maxChildAge)
		}
		if attendee.Diet == "" {
			attendee.Diet = DietNone
		}
		if !IsValidDiet(attendee.Diet) {
			return fmt.Errorf("%w: diet must be one of %s", ErrValidation, strings.Join(ValidDiets(), ", "))
		}
	}
	return nil
}

// Create stores a new response and returns it together with its edit token.
// userID ties the response to a staff account; 0 means a guest without one.
func (s *Store) Create(ctx context.Context, inviteLinkID, userID int64, params SubmitParams) (Response, string, error) {
	if err := params.normalize(); err != nil {
		return Response{}, "", err
	}
	token, err := GenerateToken()
	if err != nil {
		return Response{}, "", err
	}

	sealedToken, err := s.vault.Seal(token)
	if err != nil {
		return Response{}, "", fmt.Errorf("seal edit token: %w", err)
	}

	private, err := s.box.SealAll(params.Email, params.Phone, params.Message)
	if err != nil {
		return Response{}, "", fmt.Errorf("seal response: %w", err)
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Response{}, "", fmt.Errorf("begin response transaction: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	var owner any
	if userID > 0 {
		owner = userID
	}
	now := time.Now().UTC()
	// The limit is checked by the insert itself, so answers sent at the same
	// moment cannot both slip under it.
	res, err := tx.ExecContext(ctx,
		`INSERT INTO responses (user_id, invite_link_id, edit_token_hash, edit_token_enc, contact_name, email, phone, status, message, music_genres, music_song, submitted_at, updated_at)
		 SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
		 WHERE COALESCE((SELECT max_responses FROM invite_links WHERE id = ?), 0) = 0
		    OR (SELECT COUNT(*) FROM responses WHERE invite_link_id = ?) < (SELECT max_responses FROM invite_links WHERE id = ?)`,
		owner, inviteLinkID, tokens.Hash(token), sealedToken, params.ContactName, private[0], private[1], params.Status, private[2], params.MusicGenres, params.MusicSong, now, now,
		inviteLinkID, inviteLinkID, inviteLinkID)
	if err != nil {
		return Response{}, "", fmt.Errorf("insert response: %w", err)
	}
	if inserted, err := res.RowsAffected(); err != nil {
		return Response{}, "", fmt.Errorf("insert response: %w", err)
	} else if inserted == 0 {
		return Response{}, "", ErrLinkFull
	}
	id, err := res.LastInsertId()
	if err != nil {
		return Response{}, "", fmt.Errorf("response id: %w", err)
	}
	if err := s.writeDetails(ctx, tx, id, params, true); err != nil {
		return Response{}, "", err
	}
	if err := tx.Commit(); err != nil {
		return Response{}, "", fmt.Errorf("commit response: %w", err)
	}

	response, err := s.GetByID(ctx, id)
	return response, token, err
}

// Update replaces the response identified by its edit token.
func (s *Store) Update(ctx context.Context, token string, params SubmitParams) (Response, error) {
	existing, err := s.GetByToken(ctx, token)
	if err != nil {
		return Response{}, err
	}
	return s.update(ctx, existing.ID, params, true)
}

// UpdateByID replaces a response on behalf of the couple or witnesses. The
// contribution is left untouched so the couple can never alter or learn it;
// only a decline removes it, as it would for the guest.
func (s *Store) UpdateByID(ctx context.Context, id int64, params SubmitParams) (Response, error) {
	if _, err := s.GetByID(ctx, id); err != nil {
		return Response{}, err
	}
	params.Contribution = nil
	return s.update(ctx, id, params, params.Status == StatusNo)
}

// Delete removes a response together with its attendees and contribution.
func (s *Store) Delete(ctx context.Context, id int64) error {
	res, err := s.db.ExecContext(ctx, "DELETE FROM responses WHERE id = ?", id)
	if err != nil {
		return fmt.Errorf("delete response: %w", err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return s.DropGuests(ctx)
}

// DropGuest removes one guest account that never got a response. Other
// guests without one may be in the middle of sending theirs.
func (s *Store) DropGuest(ctx context.Context, userID int64) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM users WHERE id = ? AND role = 'guest'
		AND id NOT IN (SELECT user_id FROM responses WHERE user_id IS NOT NULL)`, userID)
	if err != nil {
		return fmt.Errorf("drop guest account: %w", err)
	}
	return nil
}

// DropGuests removes guest accounts whose response is gone.
func (s *Store) DropGuests(ctx context.Context) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM users WHERE role = 'guest'
		AND id NOT IN (SELECT user_id FROM responses WHERE user_id IS NOT NULL)`)
	if err != nil {
		return fmt.Errorf("drop guest accounts: %w", err)
	}
	return nil
}

func (s *Store) update(ctx context.Context, id int64, params SubmitParams, touchContribution bool) (Response, error) {
	if err := params.normalize(); err != nil {
		return Response{}, err
	}
	private, err := s.box.SealAll(params.Email, params.Phone, params.Message)
	if err != nil {
		return Response{}, fmt.Errorf("seal response: %w", err)
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Response{}, fmt.Errorf("begin response transaction: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := tx.ExecContext(ctx,
		`UPDATE responses SET contact_name = ?, email = ?, phone = ?, status = ?, message = ?, music_genres = ?, music_song = ?, updated_at = ?
		 WHERE id = ?`,
		params.ContactName, private[0], private[1], params.Status, private[2], params.MusicGenres, params.MusicSong, time.Now().UTC(), id); err != nil {
		return Response{}, fmt.Errorf("update response: %w", err)
	}
	if _, err := tx.ExecContext(ctx, "DELETE FROM response_attendees WHERE response_id = ?", id); err != nil {
		return Response{}, fmt.Errorf("clear attendees: %w", err)
	}
	if err := s.writeDetails(ctx, tx, id, params, touchContribution); err != nil {
		return Response{}, err
	}
	if err := tx.Commit(); err != nil {
		return Response{}, fmt.Errorf("commit response: %w", err)
	}
	return s.GetByID(ctx, id)
}

func (s *Store) writeDetails(ctx context.Context, tx *sql.Tx, responseID int64, params SubmitParams, touchContribution bool) error {
	for _, attendee := range params.Attendees {
		age := ""
		if attendee.Age != 0 {
			age = strconv.Itoa(attendee.Age)
		}
		private, err := s.box.SealAll(age, attendee.Allergies)
		if err != nil {
			return fmt.Errorf("seal attendee: %w", err)
		}
		if _, err := tx.ExecContext(ctx,
			`INSERT INTO response_attendees (response_id, name, is_child, age, photo_ok, diet, allergies) VALUES (?, ?, ?, ?, ?, ?, ?)`,
			responseID, attendee.Name, attendee.IsChild, private[0], attendee.PhotoOK, attendee.Diet, private[1]); err != nil {
			return fmt.Errorf("insert attendee: %w", err)
		}
	}
	if !touchContribution {
		return nil
	}
	if params.Contribution == nil {
		return s.contributions.DeleteByResponse(ctx, tx, responseID)
	}
	return s.contributions.Upsert(ctx, tx, responseID, *params.Contribution)
}

const responseColumns = "id, invite_link_id, contact_name, email, phone, status, message, music_genres, music_song, submitted_at, updated_at"

// GetByID returns a response by id.
func (s *Store) GetByID(ctx context.Context, id int64) (Response, error) {
	return s.queryOne(ctx, "SELECT "+responseColumns+" FROM responses WHERE id = ?", id)
}

// GetByUser returns the response that belongs to a staff account.
func (s *Store) GetByUser(ctx context.Context, userID int64) (Response, error) {
	return s.queryOne(ctx, "SELECT "+responseColumns+` FROM responses WHERE user_id = ?
		OR invite_link_id = (SELECT invite_link_id FROM users WHERE id = ?) ORDER BY user_id = ? DESC, id LIMIT 1`, userID, userID, userID)
}

// DeleteByUser removes the response that belongs to an account, if any.
func (s *Store) DeleteByUser(ctx context.Context, userID int64) error {
	response, err := s.queryOne(ctx, "SELECT "+responseColumns+" FROM responses WHERE user_id = ?", userID)
	if errors.Is(err, ErrNotFound) {
		return nil
	}
	if err != nil {
		return err
	}
	_, err = s.db.ExecContext(ctx, "DELETE FROM responses WHERE id = ?", response.ID)
	return err
}

// GetByToken returns a response by its edit token.
func (s *Store) GetByToken(ctx context.Context, token string) (Response, error) {
	if token == "" {
		return Response{}, ErrNotFound
	}
	return s.queryOne(ctx, "SELECT "+responseColumns+" FROM responses WHERE edit_token_hash = ?", tokens.Hash(token))
}

func (s *Store) queryOne(ctx context.Context, query string, args ...any) (Response, error) {
	response, err := s.scanResponse(s.db.QueryRowContext(ctx, query, args...))
	if errors.Is(err, sql.ErrNoRows) {
		return Response{}, ErrNotFound
	}
	if err != nil {
		return Response{}, fmt.Errorf("get response: %w", err)
	}
	return response, nil
}

// List returns all responses, newest first.
func (s *Store) List(ctx context.Context) ([]Response, error) {
	rows, err := s.db.QueryContext(ctx, "SELECT "+responseColumns+" FROM responses ORDER BY submitted_at DESC, id DESC")
	if err != nil {
		return nil, fmt.Errorf("list responses: %w", err)
	}
	defer rows.Close()

	result := make([]Response, 0)
	for rows.Next() {
		response, err := s.scanResponse(rows)
		if err != nil {
			return nil, fmt.Errorf("scan response: %w", err)
		}
		result = append(result, response)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate responses: %w", err)
	}
	return result, nil
}

// Attendees returns the attendees of a response.
func (s *Store) Attendees(ctx context.Context, responseID int64) ([]Attendee, error) {
	return s.queryAttendees(ctx, "WHERE response_id = ?", responseID)
}

// AllAttendees returns every attendee ordered by response and id.
func (s *Store) AllAttendees(ctx context.Context) ([]Attendee, error) {
	return s.queryAttendees(ctx, "")
}

func (s *Store) queryAttendees(ctx context.Context, where string, args ...any) ([]Attendee, error) {
	rows, err := s.db.QueryContext(ctx,
		"SELECT id, response_id, name, is_child, age, photo_ok, diet, allergies FROM response_attendees "+where+" ORDER BY response_id, id", args...)
	if err != nil {
		return nil, fmt.Errorf("list attendees: %w", err)
	}
	defer rows.Close()

	result := make([]Attendee, 0)
	for rows.Next() {
		var attendee Attendee
		var age string
		if err := rows.Scan(&attendee.ID, &attendee.ResponseID, &attendee.Name, &attendee.IsChild, &age, &attendee.PhotoOK,
			&attendee.Diet, &attendee.Allergies); err != nil {
			return nil, fmt.Errorf("scan attendee: %w", err)
		}
		if err := s.box.OpenAll(&age, &attendee.Allergies); err != nil {
			return nil, fmt.Errorf("open attendee: %w", err)
		}
		if age != "" {
			if attendee.Age, err = strconv.Atoi(age); err != nil {
				return nil, fmt.Errorf("attendee age: %w", err)
			}
		}
		result = append(result, attendee)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate attendees: %w", err)
	}
	return result, nil
}

// Summarize aggregates response statistics.
func (s *Store) Summarize(ctx context.Context) (Summary, error) {
	summary := Summary{
		StatusCounts: map[string]int{},
		DietCounts:   map[string]int{},
		Allergies:    []AllergyEntry{},
	}
	for _, status := range ValidStatuses() {
		summary.StatusCounts[status] = 0
	}
	for _, diet := range ValidDiets() {
		summary.DietCounts[diet] = 0
	}

	statusRows, err := s.db.QueryContext(ctx, "SELECT status, COUNT(*) FROM responses GROUP BY status")
	if err != nil {
		return Summary{}, fmt.Errorf("aggregate response status: %w", err)
	}
	defer statusRows.Close()
	for statusRows.Next() {
		var status string
		var count int
		if err := statusRows.Scan(&status, &count); err != nil {
			return Summary{}, fmt.Errorf("scan response status: %w", err)
		}
		summary.StatusCounts[status] += count
		summary.Responses += count
	}
	if err := statusRows.Err(); err != nil {
		return Summary{}, fmt.Errorf("iterate response status: %w", err)
	}

	attendees, err := s.AllAttendees(ctx)
	if err != nil {
		return Summary{}, err
	}
	for _, attendee := range attendees {
		summary.AttendeesAttending++
		summary.DietCounts[attendee.Diet]++
		if attendee.IsChild {
			summary.Children++
		}
		if attendee.Allergies != "" {
			summary.Allergies = append(summary.Allergies, AllergyEntry{Name: attendee.Name, Allergies: attendee.Allergies})
		}
	}
	return summary, nil
}

// MaxBulkDelete caps the responses removed by one DeleteMany call.
const MaxBulkDelete = 500

// DeleteMany removes several responses at once and returns how many existed.
func (s *Store) DeleteMany(ctx context.Context, ids []int64) (int, error) {
	if len(ids) == 0 || len(ids) > MaxBulkDelete {
		return 0, fmt.Errorf("%w: between 1 and %d ids are required", ErrValidation, MaxBulkDelete)
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, fmt.Errorf("begin delete responses: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	deleted := 0
	for _, id := range ids {
		res, err := tx.ExecContext(ctx, "DELETE FROM responses WHERE id = ?", id)
		if err != nil {
			return 0, fmt.Errorf("delete response: %w", err)
		}
		n, _ := res.RowsAffected()
		deleted += int(n)
	}
	if err := tx.Commit(); err != nil {
		return 0, fmt.Errorf("commit delete responses: %w", err)
	}
	return deleted, s.DropGuests(ctx)
}

type scanner interface {
	Scan(dest ...any) error
}

func (s *Store) scanResponse(row scanner) (Response, error) {
	var r Response
	if err := row.Scan(&r.ID, &r.InviteLinkID, &r.ContactName, &r.Email, &r.Phone, &r.Status, &r.Message, &r.MusicGenres, &r.MusicSong, &r.SubmittedAt, &r.UpdatedAt); err != nil {
		return r, err
	}
	return r, s.box.OpenAll(&r.Email, &r.Phone, &r.Message)
}

// EditTokens returns the edit token of every response, for staff who help
// guests that lost their link.
func (s *Store) EditTokens(ctx context.Context) (map[int64]string, error) {
	rows, err := s.db.QueryContext(ctx, "SELECT id, edit_token_enc FROM responses")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := map[int64]string{}
	for rows.Next() {
		var id int64
		var sealed string
		if err := rows.Scan(&id, &sealed); err != nil {
			return nil, err
		}
		result[id] = s.vault.OpenOrEmpty(sealed)
	}
	return result, rows.Err()
}

// GuestOf returns the guest account that owns a response, or 0 when the
// response has no account or belongs to staff.
func (s *Store) GuestOf(ctx context.Context, responseID int64) (int64, error) {
	var id int64
	err := s.db.QueryRowContext(ctx, `SELECT u.id FROM responses r JOIN users u ON u.id = r.user_id
		WHERE r.id = ? AND u.role = 'guest'`, responseID).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, nil
	}
	return id, err
}

// EditToken returns the edit token of one response. It is ErrNotFound when
// the token can no longer be read.
func (s *Store) EditToken(ctx context.Context, id int64) (string, error) {
	var sealed string
	err := s.db.QueryRowContext(ctx, "SELECT edit_token_enc FROM responses WHERE id = ?", id).Scan(&sealed)
	if errors.Is(err, sql.ErrNoRows) {
		return "", ErrNotFound
	}
	if err != nil {
		return "", err
	}
	token := s.vault.OpenOrEmpty(sealed)
	if token == "" {
		return "", ErrNotFound
	}
	return token, nil
}
