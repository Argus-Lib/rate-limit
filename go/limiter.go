// Package argusratelimit — token bucket / fixed / sliding window over a
// pluggable Store. Matches spec/vectors/ratelimit-v1.json. Zero dependencies.
package argusratelimit

import (
	"encoding/json"
	"math"
	"strconv"
)

// Store is the pluggable backend. Implement it for memory/redis/etc.
type Store interface {
	Get(key string) (string, bool)
	Set(key, value string, ttlSec int)
	IncrBy(key string, delta, ttlSec int) int
}

// MemoryStore is the default in-process Store.
type MemoryStore struct {
	data map[string]string
}

func NewMemoryStore() *MemoryStore { return &MemoryStore{data: map[string]string{}} }

func (m *MemoryStore) Get(key string) (string, bool) { v, ok := m.data[key]; return v, ok }
func (m *MemoryStore) Set(key, value string, _ int)  { m.data[key] = value }
func (m *MemoryStore) IncrBy(key string, delta, ttl int) int {
	n := 0
	if v, ok := m.data[key]; ok {
		n, _ = strconv.Atoi(v)
	}
	n += delta
	m.data[key] = strconv.Itoa(n)
	return n
}

type Config struct {
	Algorithm   string  // token-bucket | fixed-window | sliding-window
	Capacity    float64 // token-bucket
	RefillPerSec float64
	Limit       int
	WindowMs    int64
}

type Result struct {
	Allowed      bool
	Remaining    int
	Limit        int
	RetryAfterMs int64
}

type Limiter struct {
	store  Store
	config Config
	scope  string
}

func New(store Store, cfg Config) *Limiter { return &Limiter{store: store, config: cfg, scope: "rl"} }

func (l *Limiter) key(k string) string { return l.scope + ":" + k }

func (l *Limiter) Consume(key string, cost int, now int64) Result {
	switch l.config.Algorithm {
	case "token-bucket":
		return l.tokenBucket(key, cost, now)
	case "fixed-window":
		return l.fixedWindow(key, cost, now)
	default:
		return l.slidingWindow(key, cost, now)
	}
}

func (l *Limiter) tokenBucket(key string, cost int, now int64) Result {
	cap := l.config.Capacity
	refill := l.config.RefillPerSec
	k := l.key(key + ":bucket")
	var tokens float64 = cap
	var ts int64 = now
	if raw, ok := l.store.Get(k); ok {
		var st struct{ Tokens float64 `json:"tokens"`; Ts int64 `json:"ts"` }
		json.Unmarshal([]byte(raw), &st)
		tokens, ts = st.Tokens, st.Ts
	}
	elapsed := float64(now-ts) / 1000
	if elapsed < 0 {
		elapsed = 0
	}
	tokens = math.Min(cap, tokens+elapsed*refill)
	allowed := false
	var retry int64
	if cost > 0 && tokens >= float64(cost) {
		tokens -= float64(cost)
		allowed = true
	} else if cost > 0 {
		retry = int64(math.Ceil((float64(cost) - tokens) / refill * 1000))
	} else {
		allowed = tokens >= 1
	}
	ttl := int(math.Ceil(cap/refill*2)) + 1
	b, _ := json.Marshal(map[string]any{"tokens": tokens, "ts": now})
	l.store.Set(k, string(b), ttl)
	return Result{allowed, int(math.Floor(tokens)), int(cap), retry}
}

func (l *Limiter) fixedWindow(key string, cost int, now int64) Result {
	wms := l.config.WindowMs
	wid := now / wms
	k := l.key(key + ":window:" + strconv.FormatInt(wid, 10))
	ttl := int(math.Ceil(float64(wms)/1000)) + 1
	if cost == 0 {
		count := 0
		if raw, ok := l.store.Get(k); ok {
			count, _ = strconv.Atoi(raw)
		}
		rem := l.config.Limit - count
		if rem < 0 { rem = 0 }
		return Result{count < l.config.Limit, rem, l.config.Limit, 0}
	}
	count := l.store.IncrBy(k, cost, ttl)
	allowed := count <= l.config.Limit
	var retry int64
	if !allowed {
		retry = (wid+1)*wms - now
	}
	rem := l.config.Limit - count
	if rem < 0 { rem = 0 }
	return Result{allowed, rem, l.config.Limit, retry}
}

func (l *Limiter) slidingWindow(key string, cost int, now int64) Result {
	wms := l.config.WindowMs
	k := l.key(key + ":sliding")
	var lst []int64
	if raw, ok := l.store.Get(k); ok {
		json.Unmarshal([]byte(raw), &lst)
	}
	filtered := lst[:0]
	for _, t := range lst {
		if t > now-wms {
			filtered = append(filtered, t)
		}
	}
	lst = filtered
	allowed := len(lst)+cost <= l.config.Limit
	if cost > 0 && allowed {
		for i := 0; i < cost; i++ {
			lst = append(lst, now)
		}
	}
	ttl := int(math.Ceil(float64(wms)/1000)) + 1
	b, _ := json.Marshal(lst)
	l.store.Set(k, string(b), ttl)
	var retry int64
	if !allowed {
		var first int64 = now
		if len(lst) > 0 { first = lst[0] }
		retry = first + wms - now
	}
	rem := l.config.Limit - len(lst)
	if rem < 0 { rem = 0 }
	return Result{allowed, rem, l.config.Limit, retry}
}
