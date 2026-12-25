require('dotenv').config();
const bcrypt = require('bcryptjs');
const { create } = require('../services/accounts');
const { transaction, fail } = require('../services/database');

async function seed() {
  const name = process.env.CEO_NAME || 'System Owner';
  const email = process.env.CEO_EMAIL?.trim().toLowerCase();
  const password = process.env.CEO_PASSWORD;
  if (!email || typeof password !== 'string' || password.length < 12 || bcrypt.truncates(password)) {
    fail(400, 'CEO_EMAIL and a CEO_PASSWORD of at least 12 characters and at most 72 bytes are required');
  }
  if (!process.argv.includes('--reset-existing')) {
    await create('ceo', { name, email, password });
    return;
  }
  const hash = await bcrypt.hash(password, 12);
  await transaction(async connection => {
    const [[account]] = await connection.execute('SELECT id FROM ceo WHERE email = ? FOR UPDATE', [email]);
    if (!account) fail(404, 'CEO account not found');
    const [[owner]] = await connection.execute('SELECT role_table, role_id FROM auth_index WHERE email = ? FOR UPDATE', [email]);
    if (owner && (owner.role_table !== 'ceo' || owner.role_id !== account.id)) fail(409, 'Email belongs to another account');
    if (!owner) await connection.execute("INSERT INTO auth_index (email, role, role_table, role_id) VALUES (?, 'ceo', 'ceo', ?)", [email, account.id]);
    await connection.execute('UPDATE ceo SET password = ?, session_version = session_version + 1 WHERE id = ?', [hash, account.id]);
  });
}

seed().then(() => console.log('CEO account ready'), error => {
  console.error(error.expose ? error.message : error.code || error.name);
  process.exitCode = 1;
}).finally(() => require('../config/db').end());
