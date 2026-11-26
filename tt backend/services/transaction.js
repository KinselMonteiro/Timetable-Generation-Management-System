const db = require("../config/db");

// Runs `work(query)` in one transaction, so a failed insert never leaves the old rows deleted.
async function withTransaction(work) {
  const connection = await db.promise().getConnection();
  const query = async (sql, params = []) => (await connection.query(sql, params))[0];

  try {
    await connection.beginTransaction();
    const result = await work(query);
    await connection.commit();
    return result;
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

module.exports = { withTransaction };
