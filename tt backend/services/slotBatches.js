const db = require("../config/db");

function query(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.query(sql, params, (err, result) => (err ? reject(err) : resolve(result)));
  });
}

// Batches are stored as JSON: [{ batch: "A", subject, faculty }, ...].
function parseBatches(value) {
  if (Array.isArray(value)) return value;
  if (!value) return null;

  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) && parsed.length ? parsed : null;
  } catch (err) {
    return null;
  }
}

function serializeBatches(value) {
  const batches = parseBatches(value);
  return batches ? JSON.stringify(batches) : null;
}

// "Batch A: Faculty" for labs, "Batch A: Subject (Faculty)" when a batch takes a different subject.
function describeBatch(batch, slotSubject) {
  const faculty = batch.faculty || "Faculty TBA";
  return batch.subject && batch.subject !== slotSubject
    ? `Batch ${batch.batch}: ${batch.subject} (${faculty})`
    : `Batch ${batch.batch}: ${faculty}`;
}

// Adds the batches column and widens faculty, which holds every batch's faculty for clash checks.
async function ensureBatchesColumn() {
  const columns = await query("SHOW COLUMNS FROM timetable_slots LIKE 'batches'");
  if (columns.length) return;

  await query("ALTER TABLE timetable_slots MODIFY COLUMN faculty VARCHAR(500) NULL");
  await query("ALTER TABLE timetable_slots ADD COLUMN batches TEXT NULL AFTER faculty");
  console.log("Added batches to timetable_slots");
}

module.exports = {
  parseBatches,
  serializeBatches,
  describeBatch,
  ensureBatchesColumn
};
