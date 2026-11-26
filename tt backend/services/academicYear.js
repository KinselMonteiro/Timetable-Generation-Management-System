const db = require("../config/db");

// Academic year runs June to May, labelled like "2026-2027".
function getCurrentAcademicYear(date = new Date()) {
  const calendarYear = date.getFullYear();
  const startYear = date.getMonth() >= 5 ? calendarYear : calendarYear - 1;
  return `${startYear}-${startYear + 1}`;
}

// Odd semesters run June to November, even semesters December to May.
function getCurrentSemesterType(date = new Date()) {
  const month = date.getMonth();
  return month >= 5 && month <= 10 ? "odd" : "even";
}

function normalizeSemesterType(value) {
  const type = String(value || "").trim().toLowerCase();
  return type === "odd" || type === "even" ? type : getCurrentSemesterType();
}

function shiftAcademicYear(label, offset) {
  const startYear = Number(String(label).slice(0, 4)) + offset;
  return `${startYear}-${startYear + 1}`;
}

function normalizeAcademicYear(value) {
  const match = String(value || "").trim().match(/^(\d{4})\s*[-/]\s*(\d{2}|\d{4})$/);

  if (!match) {
    return getCurrentAcademicYear();
  }

  const startYear = Number(match[1]);
  return `${startYear}-${startYear + 1}`;
}

function query(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.query(sql, params, (err, result) => (err ? reject(err) : resolve(result)));
  });
}

// Adds an academic_year column to a table once; existing rows are tagged as the current year.
async function addAcademicYearColumn(table, indexName) {
  const tables = await query("SHOW TABLES LIKE ?", [table]);
  if (!tables.length) return;

  const columns = await query(`SHOW COLUMNS FROM ${table} LIKE 'academic_year'`);
  if (columns.length) return;

  const currentYear = getCurrentAcademicYear();
  await query(
    `ALTER TABLE ${table} ADD COLUMN academic_year VARCHAR(9) NOT NULL DEFAULT '${currentYear}' AFTER department`
  );
  await query(`ALTER TABLE ${table} ALTER COLUMN academic_year DROP DEFAULT`);
  await query(`CREATE INDEX ${indexName} ON ${table} (academic_year, department, year, semester)`);
  console.log(`Added academic_year to ${table} (existing rows set to ${currentYear})`);
}

// Every academic year is a new semester, so timetables, load sheets and student lists are all kept per year.
async function ensureAcademicYearColumn() {
  await addAcademicYearColumn("timetable_slots", "idx_timetable_selection");
  await addAcademicYearColumn("subjects", "idx_subjects_selection");
  await addAcademicYearColumn("students", "idx_students_selection");
  await addAcademicYearColumn("attendance_records", "idx_attendance_selection");
}

module.exports = {
  getCurrentAcademicYear,
  getCurrentSemesterType,
  normalizeSemesterType,
  shiftAcademicYear,
  normalizeAcademicYear,
  ensureAcademicYearColumn
};
