// Package twofactor implements TOTP as a second login factor.
package twofactor

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base32"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"strings"
	"time"

	"github.com/Breee/Wedwise/internal/sealed"
	"github.com/pquerna/otp/totp"
)

var (
	// ErrAlreadyEnabled is returned when a confirmed secret exists.
	ErrAlreadyEnabled = errors.New("two-factor login is already enabled")
	// ErrInvalidCode is returned when a code does not match.
	ErrInvalidCode = errors.New("invalid code")
)

const (
	recoveryCodeCount = 8
	stepSeconds       = 30
)

// SealedColumns lists the columns encrypted with the data key.
var SealedColumns = []sealed.Columns{{Table: "user_totp", Columns: []string{"secret_enc"}}}

// Store keeps TOTP secrets encrypted and recovery codes hashed.
type Store struct {
	db     *sql.DB
	box    *sealed.Box
	issuer string
	now    func() time.Time
	keys   *Keys
}

// SetKeys adds passkeys and hardware tokens as a second factor.
func (s *Store) SetKeys(keys *Keys) { s.keys = keys }

// NewStore keeps TOTP secrets sealed with the data key.
func NewStore(db *sql.DB, box *sealed.Box, issuer string) *Store {
	return &Store{db: db, box: box, issuer: issuer, now: time.Now}
}

// ConvertLegacy re-seals secrets that older versions encrypted with a key
// derived from the session secret. It must run before the data key box
// protects the column, and returns how many secrets were converted. Secrets
// that the session secret no longer opens stay unusable until an admin
// resets the second factor; they are never dropped silently.
func ConvertLegacy(ctx context.Context, db *sql.DB, sessionSecret string, box *sealed.Box) (int, error) {
	key := sha256.Sum256([]byte("wedwise-totp:" + sessionSecret))
	block, err := aes.NewCipher(key[:])
	if err != nil {
		return 0, err
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		return 0, err
	}
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer func() { _ = tx.Rollback() }()

	rows, err := tx.QueryContext(ctx, `SELECT user_id, secret_enc FROM user_totp`)
	if err != nil {
		return 0, err
	}
	legacy := map[int64]string{}
	for rows.Next() {
		var id int64
		var enc string
		if err := rows.Scan(&id, &enc); err != nil {
			_ = rows.Close()
			return 0, err
		}
		if !sealed.Sealed(enc) {
			legacy[id] = enc
		}
	}
	if err := errors.Join(rows.Err(), rows.Close()); err != nil {
		return 0, err
	}
	converted := 0
	for id, enc := range legacy {
		raw, err := base64.RawStdEncoding.DecodeString(enc)
		n := aead.NonceSize()
		var plain []byte
		if err == nil && len(raw) >= n {
			plain, err = aead.Open(nil, raw[:n], raw[n:], nil)
		} else if err == nil {
			err = errors.New("corrupt totp secret")
		}
		if err != nil {
			continue
		}
		converted++
		value, err := box.Seal(string(plain))
		if err != nil {
			return 0, err
		}
		if _, err := tx.ExecContext(ctx, `UPDATE user_totp SET secret_enc = ? WHERE user_id = ?`, value, id); err != nil {
			return 0, err
		}
	}
	return converted, tx.Commit()
}

func hashCode(code string) string {
	sum := sha256.Sum256([]byte(normalizeRecovery(code)))
	return hex.EncodeToString(sum[:])
}

func normalizeRecovery(code string) string {
	return strings.ToLower(strings.NewReplacer("-", "", " ", "").Replace(code))
}

// Enabled reports whether the user has any second factor.
func (s *Store) Enabled(ctx context.Context, userID int64) (bool, error) {
	totp, err := s.TOTPEnabled(ctx, userID)
	if err != nil || totp || s.keys == nil {
		return totp, err
	}
	n, err := s.keys.Count(ctx, userID)
	return n > 0, err
}

// Challenge returns WebAuthn assertion options for the user's keys.
func (s *Store) Challenge(ctx context.Context, userID int64) (any, error) {
	if s.keys == nil {
		return nil, ErrNoKeys
	}
	return s.keys.BeginLogin(ctx, userID)
}

// BeginPasskey implements auth.Passwordless.
func (s *Store) BeginPasskey(context.Context) (any, string, error) {
	if s.keys == nil {
		return nil, "", ErrNoKeys
	}
	return s.keys.BeginPasskeyLogin()
}

// FinishPasskey implements auth.Passwordless.
func (s *Store) FinishPasskey(ctx context.Context, id string, response []byte) (int64, bool, error) {
	if s.keys == nil {
		return 0, false, nil
	}
	return s.keys.FinishPasskeyLogin(ctx, id, response)
}

// TOTPEnabled reports whether the user has a confirmed authenticator app.
func (s *Store) TOTPEnabled(ctx context.Context, userID int64) (bool, error) {
	var n int
	err := s.db.QueryRowContext(ctx,
		`SELECT COUNT(*) FROM user_totp WHERE user_id = ? AND confirmed_at != ''`, userID).Scan(&n)
	return n > 0, err
}

// RecoveryCodesLeft returns the number of unused recovery codes.
func (s *Store) RecoveryCodesLeft(ctx context.Context, userID int64) (int, error) {
	var n int
	err := s.db.QueryRowContext(ctx,
		`SELECT COUNT(*) FROM user_recovery_codes WHERE user_id = ?`, userID).Scan(&n)
	return n, err
}

// Begin creates a new unconfirmed secret and returns it with its otpauth URL.
func (s *Store) Begin(ctx context.Context, userID int64, account string) (secret, url string, err error) {
	enabled, err := s.TOTPEnabled(ctx, userID)
	if err != nil {
		return "", "", err
	}
	if enabled {
		return "", "", ErrAlreadyEnabled
	}
	key, err := totp.Generate(totp.GenerateOpts{Issuer: s.issuer, AccountName: account})
	if err != nil {
		return "", "", err
	}
	enc, err := s.box.Seal(key.Secret())
	if err != nil {
		return "", "", err
	}
	_, err = s.db.ExecContext(ctx,
		`INSERT INTO user_totp (user_id, secret_enc, confirmed_at, last_step, created_at) VALUES (?, ?, '', 0, ?)
		 ON CONFLICT(user_id) DO UPDATE SET secret_enc = excluded.secret_enc, last_step = 0, created_at = excluded.created_at`,
		userID, enc, s.now().UTC().Format(time.RFC3339))
	if err != nil {
		return "", "", err
	}
	return key.Secret(), key.URL(), nil
}

// checkTOTP validates code against the stored secret and rejects reuse.
func (s *Store) checkTOTP(ctx context.Context, userID int64, code string, confirmed bool) (bool, error) {
	var enc, confirmedAt string
	var lastStep int64
	err := s.db.QueryRowContext(ctx,
		`SELECT secret_enc, confirmed_at, last_step FROM user_totp WHERE user_id = ?`, userID).
		Scan(&enc, &confirmedAt, &lastStep)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if (confirmedAt != "") != confirmed {
		return false, nil
	}
	secret, err := s.box.Open(enc)
	if err != nil {
		return false, err
	}
	// Remember the step the code belongs to, not the current one: a code
	// from the step before is still accepted, and must not work twice.
	step, ok := matchedStep(code, secret, s.now())
	if !ok || step <= lastStep {
		return false, nil
	}
	_, err = s.db.ExecContext(ctx, `UPDATE user_totp SET last_step = ? WHERE user_id = ?`, step, userID)
	return err == nil, err
}

// matchedStep returns the time step code is valid for, looking one step
// either side of now.
func matchedStep(code, secret string, now time.Time) (int64, bool) {
	for _, offset := range []int64{0, -1, 1} {
		at := now.Add(time.Duration(offset*stepSeconds) * time.Second)
		ok, _ := totp.ValidateCustom(code, secret, at, totp.ValidateOpts{Period: stepSeconds, Digits: 6})
		if ok {
			return at.Unix() / stepSeconds, true
		}
	}
	return 0, false
}

// Confirm activates the pending secret and returns fresh recovery codes,
// which are shown once and stored only as hashes.
func (s *Store) Confirm(ctx context.Context, userID int64, code string) ([]string, error) {
	ok, err := s.checkTOTP(ctx, userID, strings.TrimSpace(code), false)
	if err != nil {
		return nil, err
	}
	if !ok {
		return nil, ErrInvalidCode
	}
	codes := make([]string, recoveryCodeCount)
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.ExecContext(ctx, `DELETE FROM user_recovery_codes WHERE user_id = ?`, userID); err != nil {
		return nil, err
	}
	for i := range codes {
		raw := make([]byte, 10)
		if _, err := rand.Read(raw); err != nil {
			return nil, err
		}
		c := strings.ToLower(base32.StdEncoding.WithPadding(base32.NoPadding).EncodeToString(raw))
		codes[i] = c[:4] + "-" + c[4:8] + "-" + c[8:12] + "-" + c[12:16]
		if _, err := tx.ExecContext(ctx,
			`INSERT INTO user_recovery_codes (code_hash, user_id) VALUES (?, ?)`, hashCode(codes[i]), userID); err != nil {
			return nil, err
		}
	}
	if _, err := tx.ExecContext(ctx, `UPDATE user_totp SET confirmed_at = ? WHERE user_id = ?`,
		s.now().UTC().Format(time.RFC3339), userID); err != nil {
		return nil, err
	}
	return codes, tx.Commit()
}

// Verify accepts a current TOTP code, an unused recovery code (consumed) or
// a WebAuthn assertion as JSON.
func (s *Store) Verify(ctx context.Context, userID int64, code string) (bool, error) {
	code = strings.TrimSpace(code)
	if strings.HasPrefix(code, "{") {
		if s.keys == nil {
			return false, nil
		}
		return s.keys.FinishLogin(ctx, userID, []byte(code))
	}
	if len(code) == 6 {
		return s.checkTOTP(ctx, userID, code, true)
	}
	res, err := s.db.ExecContext(ctx,
		`DELETE FROM user_recovery_codes WHERE user_id = ? AND code_hash = ?`, userID, hashCode(code))
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n == 1, err
}

// Disable removes the secret and all recovery codes.
func (s *Store) Disable(ctx context.Context, userID int64) error {
	if _, err := s.db.ExecContext(ctx, `DELETE FROM user_recovery_codes WHERE user_id = ?`, userID); err != nil {
		return err
	}
	_, err := s.db.ExecContext(ctx, `DELETE FROM user_totp WHERE user_id = ?`, userID)
	return err
}
