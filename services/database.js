const db = require('../config/db').promise();

async function transaction(work) {
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const result = await work(connection);
    await connection.commit();
    return result;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

function fail(status, message) {
  throw Object.assign(new Error(message), { status, expose: true });
}

function id(value) {
  if ((typeof value !== 'number' && (typeof value !== 'string' || !/^\d+$/.test(value))) ||
      !Number.isSafeInteger(Number(value)) || Number(value) < 1 || Number(value) > 2147483647) {
    fail(400, 'Invalid identifier');
  }
  return Number(value);
}

module.exports = { db, transaction, fail, id };
