const fs = require('node:fs/promises');
const path = require('node:path');
const mysql = require('mysql2/promise');

async function migrate(options, { fresh = false } = {}) {
  const connection = await mysql.createConnection({ ...options, multipleStatements: true, timezone: 'Z' });
  const root = path.join(__dirname, '..');
  try {
    const [[lock]] = await connection.execute("SELECT GET_LOCK(CONCAT('taskmaster:migrate:', LEFT(DATABASE(), 40)), 30) AS acquired");
    if (lock.acquired !== 1) throw new Error('Could not acquire migration lock');
    if (fresh) {
      const [[{ count }]] = await connection.execute(
        'SELECT COUNT(*) AS count FROM information_schema.tables WHERE table_schema = DATABASE()'
      );
      if (Number(count)) throw new Error('--fresh requires an empty database');
      await connection.query(await fs.readFile(path.join(root, 'schema_agency_erp.sql'), 'utf8'));
    }
    await connection.query('CREATE TABLE IF NOT EXISTS schema_migrations (' +
      'version VARCHAR(150) PRIMARY KEY, started_at DATETIME NOT NULL, applied_at DATETIME NULL) ENGINE=InnoDB');
    const [[dirty]] = await connection.execute('SELECT version FROM schema_migrations WHERE applied_at IS NULL LIMIT 1');
    if (dirty) throw new Error('Review incomplete migration before attempting recovery: ' + dirty.version);
    const directory = path.join(root, 'migrations');
    const files = (await fs.readdir(directory)).filter(file => /^\d+_.+\.sql$/.test(file)).sort();
    for (const file of files) {
      const [[applied]] = await connection.execute('SELECT version FROM schema_migrations WHERE version = ?', [file]);
      if (applied) continue;
      await connection.execute('INSERT INTO schema_migrations (version, started_at) VALUES (?, UTC_TIMESTAMP())', [file]);
      await connection.query(await fs.readFile(path.join(directory, file), 'utf8'));
      await connection.execute('UPDATE schema_migrations SET applied_at = UTC_TIMESTAMP() WHERE version = ?', [file]);
      console.log('Applied ' + file);
    }
  } finally {
    await connection.end();
  }
}

if (require.main === module) {
  require('dotenv').config();
  const { DB_HOST, DB_PORT, DB_USER, DB_PASS, DB_NAME } = process.env;
  if (!DB_NAME || !DB_USER) throw new Error('DB_NAME and DB_USER are required');
  migrate({ host: DB_HOST, port: Number(DB_PORT || 3306), user: DB_USER, password: DB_PASS, database: DB_NAME },
    { fresh: process.argv.includes('--fresh') }).catch(error => {
    console.error(error.code || error.message);
    process.exitCode = 1;
  });
}

module.exports = { migrate };
