package argusratelimit

import (
	"encoding/json"
	"os"
	"testing"
)

type step struct {
	Now       int64 `json:"now"`
	Cost      int   `json:"cost"`
	Allowed   bool  `json:"allowed"`
	Remaining int   `json:"remaining"`
}
type vecCase struct {
	Config struct {
		Algorithm    string  `json:"algorithm"`
		Capacity     float64 `json:"capacity"`
		RefillPerSec float64 `json:"refillPerSec"`
		Limit        int     `json:"limit"`
		WindowMs     int64   `json:"windowMs"`
	} `json:"config"`
	Steps []step `json:"steps"`
}

func TestVectors(t *testing.T) {
	b, err := os.ReadFile("../spec/vectors/ratelimit-v1.json")
	if err != nil { t.Fatalf("read: %v", err) }
	var v struct{ Cases map[string]vecCase `json:"cases"` }
	if err := json.Unmarshal(b, &v); err != nil { t.Fatalf("parse: %v", err) }

	for name, c := range v.Cases {
		lim := New(NewMemoryStore(), Config{
			Algorithm: c.Config.Algorithm, Capacity: c.Config.Capacity,
			RefillPerSec: c.Config.RefillPerSec, Limit: c.Config.Limit, WindowMs: c.Config.WindowMs,
		})
		for i, s := range c.Steps {
			r := lim.Consume("k", s.Cost, s.Now)
			if r.Allowed != s.Allowed || r.Remaining != s.Remaining {
				t.Errorf("%s step %d: got allowed=%v rem=%d want allowed=%v rem=%d", name, i, r.Allowed, r.Remaining, s.Allowed, s.Remaining)
			}
		}
	}
}
