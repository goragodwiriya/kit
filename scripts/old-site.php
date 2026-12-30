<?php
/**
 * Prints what Kit takes over from the ai website as JSON: the OpenRouter key,
 * the models and the chats of the super admin. Started by Kit (src/main/old.ts),
 * which reads it from the pipe; do not run it where others see the output.
 */
$site = rtrim($argv[1] ?? '', '/').'/';
foreach (['Kotchasan/Password.php', 'Gcms/Gateway/SecretCipher.php', 'Gcms/Gateway/KotchasanCipher.php'] as $file) {
    require $site.$file;
}
$settings = include $site.'settings/database.php';
$c = $settings['default'] ?? $settings['mysql'];
$config = include $site.'settings/config.php';
$driver = $c['dbdriver'] ?? 'pgsql';
$pdo = new PDO($driver.':host='.($c['hostname'] ?? 'localhost').';port='.($c['port'] ?? 5432).';dbname='.$c['dbname'], $c['username'], $c['password'], [
    PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
    PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC
]);
$t = ($c['prefix'] ?? 'app').'_ai';
$key = '';
foreach ($pdo->query("SELECT k.encrypted_secret FROM \"{$t}_provider_credentials\" k JOIN \"{$t}_providers\" p ON p.id = k.provider_id
    WHERE k.status = 'active' AND p.status = 'active' AND p.base_url LIKE '%openrouter.ai%' ORDER BY k.weight DESC") as $row) {
    try {
        $key = (new Gcms\Gateway\KotchasanCipher($config['password_key'] ?? ''))->decrypt($row['encrypted_secret']);
        break;
    } catch (Throwable $e) {
        // made with another password_key
    }
}
$models = $pdo->query("SELECT m.public_model_id, m.model_code FROM \"{$t}_provider_models\" m JOIN \"{$t}_providers\" p ON p.id = m.provider_id
    WHERE p.base_url LIKE '%openrouter.ai%'")->fetchAll(PDO::FETCH_KEY_PAIR);
$chats = $pdo->query("SELECT id, title, model, updated_at AS updated, messages FROM \"{$t}_chat_conversations\" WHERE user_id = 1 ORDER BY updated_at")->fetchAll();
foreach ($chats as &$chat) {
    // an answer that is being written is not a message yet
    $chat['messages'] = array_values(array_filter(json_decode($chat['messages'], true) ?: [], static fn ($m) => isset($m['role'])));
    $chat['model'] = (string) $chat['model'];
}
echo json_encode(['key' => $key, 'models' => (object) $models, 'chats' => $chats], JSON_UNESCAPED_UNICODE | JSON_INVALID_UTF8_SUBSTITUTE);
