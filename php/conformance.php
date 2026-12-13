<?php
declare(strict_types=1);
require __DIR__ . '/argus_ratelimit.php';
use ArgusRateLimit\{MemoryStore, StoreLimiter, Config};

$v = json_decode(file_get_contents($argv[1]), true);
$fails = 0;
foreach ($v['cases'] as $name => $case) {
    $c = $case['config'];
    $cfg = new Config($c['algorithm'], $c['capacity'] ?? 0, $c['refillPerSec'] ?? 0, $c['limit'] ?? 0, $c['windowMs'] ?? 0);
    $lim = new StoreLimiter(new MemoryStore(), $cfg);
    foreach ($case['steps'] as $i => $s) {
        $r = $lim->consume('k', $s['cost'], $s['now']);
        if ($r->allowed !== $s['allowed'] || $r->remaining !== $s['remaining']) {
            echo "  FAIL $name step $i\n"; $fails++;
        }
    }
    if ($fails === 0) echo "  PASS $name\n";
}
echo $fails === 0 ? "RATE-LIMIT (php): all cases passed\n" : "RATE-LIMIT (php): $fails failures\n";
exit($fails === 0 ? 0 : 1);
