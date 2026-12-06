<?php
// Read-only aggregate inspection. Never emit message values or credential columns.
$db = new SQLite3('/var/www/html/data/nextcloud.db', SQLITE3_OPEN_READONLY);
$db->exec('PRAGMA query_only=ON');
$db->exec('BEGIN');
$tables = [];
$names = $db->query("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'oc_mail_%' ORDER BY name");
while ($entry = $names->fetchArray(SQLITE3_ASSOC)) {
    $name = $entry['name'];
    if (!preg_match('/^oc_mail_[a-z_]+$/', $name)) throw new Exception('unexpected-schema-name');
    $columns = [];
    $rows = $db->query('PRAGMA table_info("'.$name.'")');
    while ($column = $rows->fetchArray(SQLITE3_ASSOC)) $columns[] = ['name'=>$column['name'], 'type'=>$column['type']];
    $tables[] = ['name'=>$name, 'rows'=>$db->querySingle('SELECT COUNT(*) FROM "'.$name.'"'), 'columns'=>$columns];
}
$messages = $db->querySingle('SELECT COUNT(*) messages, SUM(CASE WHEN preview_text IS NOT NULL THEN 1 ELSE 0 END) previews, MAX(length(preview_text)) longestPreview, SUM(CASE WHEN flag_attachments=1 THEN 1 ELSE 0 END) attachmentFlags FROM oc_mail_messages', true);
$sync = $db->querySingle('SELECT COUNT(*) mailboxes, SUM(CASE WHEN sync_new_token IS NOT NULL THEN 1 ELSE 0 END) withSyncToken FROM oc_mail_mailboxes', true);
$db->exec('ROLLBACK');
$files=['count'=>0,'bytes'=>0,'mailAppDataFiles'=>0,'mailAppDataBytes'=>0];
foreach(new RecursiveIteratorIterator(new RecursiveDirectoryIterator('/var/www/html/data',FilesystemIterator::SKIP_DOTS)) as $file) {
    if (!$file->isFile() || $file->isLink()) continue;
    $files['count']++; $files['bytes'] += $file->getSize();
    if(preg_match('~/appdata_[^/]+/mail(?:/|_)~', $file->getPathname())) {
        $files['mailAppDataFiles']++; $files['mailAppDataBytes'] += $file->getSize();
    }
}
echo json_encode(['tables'=>$tables,'messages'=>$messages,'sync'=>$sync,'dataDirectory'=>$files],JSON_THROW_ON_ERROR);
