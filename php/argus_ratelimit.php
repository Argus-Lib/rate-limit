<?php
declare(strict_types=1);

namespace ArgusRateLimit;

interface Store
{
    public function get(string $key): ?string;
    public function set(string $key, string $value, ?int $ttlSec = null): void;
    public function incrBy(string $key, int $delta, ?int $ttlSec = null): int;
}

/** Default in-process store. Replace with a Redis/DB-backed Store for production. */
final class MemoryStore implements Store
{
    /** @var array<string,string> */
    private array $data = [];
    public function get(string $key): ?string { return $this->data[$key] ?? null; }
    public function set(string $key, string $value, ?int $ttlSec = null): void { $this->data[$key] = $value; }
    public function incrBy(string $key, int $delta, ?int $ttlSec = null): int
    {
        $n = (int)($this->data[$key] ?? '0') + $delta;
        $this->data[$key] = (string)$n;
        return $n;
    }
}

final class Config
{
    public function __construct(
        public string $algorithm,
        public float $capacity = 0,
        public float $refillPerSec = 0,
        public int $limit = 0,
        public int $windowMs = 0,
    ) {}
}

final class Result
{
    public function __construct(
        public bool $allowed,
        public int $remaining,
        public int $limit,
        public int $retryAfterMs,
    ) {}
}

final class StoreLimiter
{
    public function __construct(private Store $store, private Config $config, private string $scope = 'rl') {}

    private function key(string $k): string { return $this->scope . ':' . $k; }

    public function consume(string $key, int $cost = 1, ?int $now = null): Result
    {
        $now ??= (int) round(microtime(true) * 1000);
        return match ($this->config->algorithm) {
            'token-bucket' => $this->tokenBucket($key, $cost, $now),
            'fixed-window' => $this->fixedWindow($key, $cost, $now),
            'sliding-window' => $this->slidingWindow($key, $cost, $now),
        };
    }

    private function tokenBucket(string $key, int $cost, int $now): Result
    {
        $cfg = $this->config;
        $k = $this->key("$key:bucket");
        $raw = $this->store->get($k);
        $tokens = $cfg->capacity;
        $ts = $now;
        if ($raw !== null) { $st = json_decode($raw, true); $tokens = $st['tokens']; $ts = $st['ts']; }
        $tokens = min($cfg->capacity, $tokens + max(0, $now - $ts) / 1000 * $cfg->refillPerSec);
        $allowed = false; $retry = 0;
        if ($cost > 0 && $tokens >= $cost) { $tokens -= $cost; $allowed = true; }
        elseif ($cost > 0) { $retry = (int) ceil(($cost - $tokens) / $cfg->refillPerSec * 1000); }
        else { $allowed = $tokens >= 1; }
        $ttl = (int) ceil($cfg->capacity / $cfg->refillPerSec * 2) + 1;
        $this->store->set($k, json_encode(['tokens' => $tokens, 'ts' => $now]), $ttl);
        return new Result($allowed, (int) floor($tokens), (int) $cfg->capacity, $retry);
    }

    private function fixedWindow(string $key, int $cost, int $now): Result
    {
        $cfg = $this->config;
        $wid = intdiv($now, $cfg->windowMs);
        $k = $this->key("$key:window:$wid");
        $ttl = (int) ceil($cfg->windowMs / 1000) + 1;
        if ($cost === 0) {
            $count = (int)($this->store->get($k) ?? '0');
            return new Result($count < $cfg->limit, max(0, $cfg->limit - $count), $cfg->limit, 0);
        }
        $count = $this->store->incrBy($k, $cost, $ttl);
        $allowed = $count <= $cfg->limit;
        $retry = $allowed ? 0 : ($wid + 1) * $cfg->windowMs - $now;
        return new Result($allowed, max(0, $cfg->limit - $count), $cfg->limit, $retry);
    }

    private function slidingWindow(string $key, int $cost, int $now): Result
    {
        $cfg = $this->config;
        $k = $this->key("$key:sliding");
        $raw = $this->store->get($k);
        $lst = array_values(array_filter($raw ? json_decode($raw, true) : [], fn($t) => $t > $now - $cfg->windowMs));
        $allowed = count($lst) + $cost <= $cfg->limit;
        if ($cost > 0 && $allowed) { for ($i = 0; $i < $cost; $i++) { $lst[] = $now; } }
        $this->store->set($k, json_encode($lst), (int) ceil($cfg->windowMs / 1000) + 1);
        $retry = $allowed ? 0 : max(0, ($lst[0] ?? $now) + $cfg->windowMs - $now);
        return new Result($allowed, max(0, $cfg->limit - count($lst)), $cfg->limit, $retry);
    }
}
