package twofactor

import (
	"testing"
	"time"

	"github.com/pquerna/otp/totp"
)

func TestMatchedStepIsTheCodesOwnStep(t *testing.T) {
	key, err := totp.Generate(totp.GenerateOpts{Issuer: "test", AccountName: "test"})
	if err != nil {
		t.Fatal(err)
	}
	used := time.Unix(1_800_000_029, 0) // last second of a step
	code, err := totp.GenerateCode(key.Secret(), used)
	if err != nil {
		t.Fatal(err)
	}
	first, ok := matchedStep(code, key.Secret(), used)
	if !ok {
		t.Fatal("code not accepted in its own step")
	}
	// One second later the next step has begun; the code still matches, but
	// as the same step, so a reuse check against the stored step refuses it.
	again, ok := matchedStep(code, key.Secret(), used.Add(time.Second))
	if !ok || again != first {
		t.Fatalf("step after the boundary: %d, want %d", again, first)
	}
	if _, ok := matchedStep(code, key.Secret(), used.Add(2*time.Minute)); ok {
		t.Fatal("old code accepted")
	}
}
