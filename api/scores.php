<?php
// Holiday Chain — shared high score list.
//   GET  scores.php                 -> { "scores": [ { "name": "ABC", "score": 1200 }, ... ] }  (top 10)
//   POST scores.php {name, score}   -> the same list, plus "rank" (1-based place of the new entry, or null)
//
// Scores live in one JSON file outside the web folder, so they survive every upload of the game.
// To remove an entry by hand, edit that file: <home>/holiday-chain-data/scores.json
//
// A browser game cannot prove a score is real. The checks here keep the list tidy
// (valid initials, a sane score, a limit on how fast one visitor can post); they are not anti-cheat.

declare(strict_types=1);

const SHOWN = 10;            // places on the public list
const KEPT = 200;            // entries kept in the file
const MAX_SCORE = 500000;    // far above any real round; anything higher is refused
const MIN_GAP_S = 5;         // one visitor may post this often...
const MAX_PER_HOUR = 60;     // ...and no more than this many times an hour
// Initials that spell something a family page should not show.
const BLOCKED = ['ASS', 'FUK', 'FUC', 'FCK', 'FUQ', 'FUX', 'FAG', 'NIG', 'NGR', 'KKK', 'CUM', 'SEX', 'TIT', 'DIK', 'DIC',
    'COK', 'COC', 'KOK', 'PUS', 'VAG', 'JIZ', 'HOE', 'WOP', 'KYS', 'FAP', 'CUK',
    'SUK', 'SUC', 'NAZ', 'KUM', 'A55', 'F4G', 'N1G', 'T1T', 'D1K', 'D1C', 'C0K', 'C0C', 'S3X'];

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');

function reply(int $status, array $body): never
{
    http_response_code($status);
    echo json_encode($body);
    exit;
}

function dataDir(): string
{
    $dir = getenv('HC_DATA_DIR') ?: dirname(rtrim($_SERVER['DOCUMENT_ROOT'] ?? __DIR__, '/')) . '/holiday-chain-data';
    if (!is_dir($dir) && !@mkdir($dir, 0700, true) && !is_dir($dir)) reply(500, ['error' => 'The score list is unavailable.']);
    return $dir;
}

/** Open a JSON file under an exclusive lock, pass its contents to $change, and save what it returns. */
function withFile(string $path, callable $change): mixed
{
    $handle = fopen($path, 'c+');
    if (!$handle || !flock($handle, LOCK_EX)) reply(500, ['error' => 'The score list is unavailable.']);
    $data = json_decode(stream_get_contents($handle) ?: '[]', true);
    [$next, $result] = $change(is_array($data) ? $data : []);
    if ($next !== null) {
        ftruncate($handle, 0);
        rewind($handle);
        fwrite($handle, json_encode($next));
        fflush($handle);
    }
    flock($handle, LOCK_UN);
    fclose($handle);
    return $result;
}

function topScores(array $all): array
{
    return array_map(fn ($e) => ['name' => $e['name'], 'score' => $e['score']], array_slice($all, 0, SHOWN));
}

$dir = dataDir();
$scoresFile = $dir . '/scores.json';
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';

if ($method === 'GET') {
    reply(200, ['scores' => withFile($scoresFile, fn ($all) => [null, topScores($all)])]);
}
if ($method !== 'POST') {
    header('Allow: GET, POST');
    reply(405, ['error' => 'Method not allowed.']);
}

// Only the game's own page may post.
$origin = $_SERVER['HTTP_ORIGIN'] ?? '';
if ($origin !== '' && parse_url($origin, PHP_URL_HOST) !== preg_replace('/:\d+$/', '', $_SERVER['HTTP_HOST'] ?? '')) {
    reply(403, ['error' => 'Not allowed.']);
}

$body = json_decode(file_get_contents('php://input', false, null, 0, 2000) ?: '', true);
$name = strtoupper(trim((string) ($body['name'] ?? '')));
$score = $body['score'] ?? null;
if (!preg_match('/^[A-Z0-9]{1,3}$/', $name)) reply(422, ['error' => 'Use 1 to 3 letters or numbers.']);
if (in_array($name, BLOCKED, true)) reply(422, ['error' => 'Please pick different initials.']);
if (!is_int($score) || $score < 1 || $score > MAX_SCORE) reply(422, ['error' => 'That score cannot be saved.']);

// Rate limit per visitor. The address is stored only as a salted hash, and only for an hour.
$saltFile = $dir . '/salt';
if (!is_file($saltFile)) @file_put_contents($saltFile, bin2hex(random_bytes(16)), LOCK_EX);
$visitor = hash('sha256', (string) @file_get_contents($saltFile) . ($_SERVER['REMOTE_ADDR'] ?? ''));
$now = time();
$allowed = withFile($dir . '/rate.json', function (array $seen) use ($visitor, $now) {
    foreach ($seen as $who => $times) {
        $seen[$who] = array_values(array_filter($times, fn ($t) => $t > $now - 3600));
        if (!$seen[$who]) unset($seen[$who]);
    }
    $mine = $seen[$visitor] ?? [];
    if (count($mine) >= MAX_PER_HOUR || ($mine && $now - max($mine) < MIN_GAP_S)) return [$seen, false];
    $seen[$visitor] = [...$mine, $now];
    return [$seen, true];
});
if (!$allowed) reply(429, ['error' => 'Too many scores at once. Try again in a moment.']);

$result = withFile($scoresFile, function (array $all) use ($name, $score, $now) {
    $entry = ['name' => $name, 'score' => $score, 'time' => $now];
    $all[] = $entry;
    // Highest first; of two equal scores the earlier one stays ahead.
    usort($all, fn ($a, $b) => [$b['score'], $a['time']] <=> [$a['score'], $b['time']]);
    $all = array_slice($all, 0, KEPT);
    $place = array_search($entry, $all, true);
    $rank = $place !== false && $place < SHOWN ? $place + 1 : null;
    return [$all, ['scores' => topScores($all), 'rank' => $rank]];
});
reply(200, $result);
