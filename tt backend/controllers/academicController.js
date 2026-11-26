const db = require("../config/db");
const XLSX = require("xlsx");
const { generateEmptySlots, generateFirstYearSlots, generateTimetable, normalizeFacultyName, facultyNamesMatch, splitLabHours, timeRangesOverlap, normalizeType, PERIODS, FIRST_YEAR_PERIODS } = require("../services/slotEngine");
const { getCurrentAcademicYear, shiftAcademicYear, normalizeAcademicYear, normalizeSemesterType } = require("../services/academicYear");
const { prepareSubjectsForTimetable } = require("../services/parallelSubjects");
const { parseBatches, serializeBatches } = require("../services/slotBatches");
const { validateTimetable, findFacultyBottlenecks } = require("../services/timetableValidation");
const { withTransaction } = require("../services/transaction");

const DAYS = ["MON", "TUE", "WED", "THU", "FRI", "SAT"];

function query(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.query(sql, params, (err, result) => {
      if (err) {
        reject(err);
        return;
      }
      resolve(result);
    });
  });
}

function normalizeDepartment(value) {
  const rawValue = String(value || "ECS").trim().toUpperCase();
  const compactValue = rawValue.replace(/[\s&/-]+/g, "_");

  if (compactValue === "SCIENCE_HUMANITIES" || compactValue === "SCIENCE_AND_HUMANITIES") {
    return "SCIENCE_HUMANITIES";
  }

  return compactValue;
}

function normalizeSemesterValue(value) {
  const rawValue = String(value || "").trim().toUpperCase();
  const romanMap = {
    I: 1,
    II: 2,
    III: 3,
    IV: 4,
    V: 5,
    VI: 6,
    VII: 7,
    VIII: 8
  };

  if (romanMap[rawValue]) {
    return romanMap[rawValue];
  }

  const numericValue = Number(value);
  return Number.isFinite(numericValue) ? numericValue : null;
}

function inferYearFromSemester(semester) {
  const numericSemester = normalizeSemesterValue(semester);
  if (!numericSemester) return null;
  return Math.ceil(numericSemester / 2);
}

function normalizeRowKeys(row) {
  return Object.entries(row).reduce((result, [key, value]) => {
    const normalizedKey = String(key || "")
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "");

    if (normalizedKey) {
      result[normalizedKey] = value;
    }

    return result;
  }, {});
}

function getCellValue(row, aliases) {
  for (const alias of aliases) {
    const normalizedAlias = alias.replace(/[^a-z0-9]+/gi, "").toLowerCase();
    if (Object.prototype.hasOwnProperty.call(row, normalizedAlias)) {
      return row[normalizedAlias];
    }
  }

  return null;
}

function normalizeSubjectTypeForStorage(type, subject) {
  const typeValue = String(type || "").trim().toUpperCase();
  const subjectValue = String(subject || "").trim().toUpperCase();

  if (subjectValue.includes("PROJECT MANAGEMENT")) {
    return subjectValue.includes("LAB") ? "LAB" : "THEORY";
  }
  if (
    typeValue.includes("LAB")
    || typeValue.includes("PRACTICAL")
    || typeValue.includes("WORKSHOP")
    || subjectValue.includes("LAB")
  ) {
    return "LAB";
  }
  if (typeValue.includes("TUTORIAL") || subjectValue.includes("TUTORIAL")) return "TUTORIAL";
  if (typeValue.includes("PROJECT")) return "PROJECT";
  if (typeValue.includes("THEORY")) return "THEORY";
  if (subjectValue.includes("PROJECT")) return "PROJECT";

  return "THEORY";
}

function isLabLikeType(type) {
  const typeValue = String(type || "").trim().toUpperCase();
  return typeValue.includes("LAB")
    || typeValue.includes("PRACTICAL")
    || typeValue.includes("WORKSHOP");
}

function getTimetableHoursForUpload(row, type, fallbackHours) {
  const batchDuration = Number(getCellValue(row, [
    "batch_duration", "batchduration", "durationperbatch", "batchhours", "hoursperbatch"
  ]));

  if (isLabLikeType(type) && Number.isFinite(batchDuration) && batchDuration > 0) {
    return batchDuration;
  }

  return fallbackHours;
}

function hasRowsMissingHours(rows) {
  return rows.some((row) => {
    const normalizedRow = normalizeRowKeys(row);
    const subject = getCellValue(normalizedRow, ["subject", "subjects", "course", "coursetitle", "name"]);
    const type = normalizeSubjectTypeForStorage(
      getCellValue(normalizedRow, ["type", "subjecttype"]),
      subject
    );
    const hours = getCellValue(normalizedRow, [
      "hours", "hrs", "hoursperweek", "weeklyhours",
      "theory", "lecture", "lectures", "l",
      "practical", "lab", "practicals", "p",
      "tutorial", "tutorials", "t"
    ]);

    return subject && type && (hours === null || hours === "");
  });
}

function estimateLabBlockCount(subjects) {
  return subjects.reduce((count, subject) => {
    const type = String(subject.type || "").toUpperCase();
    const name = String(subject.name || "").toUpperCase();
    const isLab = type.includes("LAB")
      || type.includes("PRACTICAL")
      || type.includes("WORKSHOP")
      || name.includes("LAB")
      || name.includes("WORKSHOP");

    if (!isLab) {
      return count;
    }

    if (subject.segmentBatches) return count + subject.segmentBatches.length;
    const segments = splitLabHours(Number(subject.hoursPerWeek) || 0);
    return count + (segments ? segments.length : 0);
  }, 0);
}

function splitFacultyNames(faculty) {
  if (isPlaceholderFaculty(faculty)) {
    return [];
  }

  return String(faculty || "")
    .split(/\s*(?:\/|,|&|\band\b)\s*/i)
    .map((name) => name.trim())
    .filter((name) => !isPlaceholderFaculty(name))
    .filter(Boolean);
}

function isPlaceholderFaculty(name) {
  const value = String(name || "").trim().toLowerCase();
  return !value
    || value === "none"
    || value === "-"
    || value === "tba"
    || value === "faculty tba"
    || value === "elective faculty"
    || value === "open elective faculty"
    || value === "honor faculty"
    || value === "honors faculty"
    || value === "major/minor faculty"
    || value.startsWith("unassigned")
    || value.startsWith("not assigned");
}

function buildClashScopeWhere(department, semester) {
  const numericSemester = Number(semester);

  if (numericSemester <= 2) {
    return {
      where: "1 = 1",
      params: []
    };
  }

  // M.E. programs share faculty with one another and undergraduate departments.
  if (["ME_CIVIL", "ME_DATA_SCIENCE"].includes(department)) {
    return { where: "1 = 1", params: [] };
  }

  // Both Computer sections share faculty, including timetables saved under the
  // original COMP department name.
  if (["COMP", "COMP1", "COMP2"].includes(department)) {
    return {
      where: "(department IN ('COMP', 'COMP1', 'COMP2', 'ME_CIVIL', 'ME_DATA_SCIENCE') OR semester IN (1, 2))",
      params: []
    };
  }

  return {
    where: "(department = ? OR department IN ('ME_CIVIL', 'ME_DATA_SCIENCE') OR semester IN (1, 2))",
    params: [department]
  };
}

async function getLockedFacultyBookings(academicYear, department, year, semester) {
  const scope = buildClashScopeWhere(department, semester);
  const lockSql = `
    SELECT faculty, day, time
    FROM timetable_slots
    WHERE academic_year = ?
      AND faculty IS NOT NULL
      AND faculty <> ''
      AND ${scope.where}
      AND NOT (department = ? AND year = ? AND semester = ?)
  `;
  const lockedRows = await query(lockSql, [academicYear, ...scope.params, department, year, semester]);

  return lockedRows.flatMap((slot) => {
    return splitFacultyNames(slot.faculty).map((faculty) => {
      return `${normalizeFacultyName(faculty)}__${slot.day}__${slot.time}`;
    });
  });
}

async function findSwapFacultyConflicts(academicYear, department, year, semester, placements) {
  const scope = buildClashScopeWhere(department, semester);
  const conflicts = [];

  for (const placement of placements) {
    const facultyNames = splitFacultyNames(placement.faculty);
    if (!facultyNames.length) continue;

    const sql = `
      SELECT department, year, semester, subject, faculty, day, time
      FROM timetable_slots
      WHERE academic_year = ?
        AND ${scope.where}
        AND day = ?
        AND faculty IS NOT NULL
        AND faculty <> ''
        AND NOT (department = ? AND year = ? AND semester = ?)
    `;
    const params = [academicYear, ...scope.params, placement.day, department, year, semester];
    const rows = await query(sql, params);

    // Compare whole names, so "Ram" never matches "Ramesh".
    conflicts.push(...rows.filter((row) => {
      return timeRangesOverlap(row.time, placement.time)
        && splitFacultyNames(row.faculty).some((name) => facultyNames.some((faculty) => facultyNamesMatch(name, faculty)));
    }));
  }

  return conflicts;
}

function normalizeUploadRows(rows, defaults = {}) {
  const values = [];

  for (const row of rows) {
    const normalizedRow = normalizeRowKeys(row);
    const department = normalizeDepartment(
      getCellValue(normalizedRow, ["department", "dept", "branch"]) || defaults.department
    );
    const semester = normalizeSemesterValue(
      getCellValue(normalizedRow, ["semester", "sem", "semesterno", "semesterno"]) || defaults.semester
    );
    const year = Number(
      getCellValue(normalizedRow, ["year", "academicyear", "yearofstudy"]) || defaults.year
    ) || inferYearFromSemester(semester);
    const faculty = getCellValue(normalizedRow, ["faculty", "staff", "teacher", "professor"]) || null;
    const subject = getCellValue(normalizedRow, ["subject", "subjects", "course", "coursetitle", "name"]);
    const hours = Number(getCellValue(normalizedRow, ["hours", "hrs", "hoursperweek", "weeklyhours"]));
    const type = normalizeSubjectTypeForStorage(
      getCellValue(normalizedRow, ["type", "subjecttype"]),
      subject
    );
    const timetableHours = getTimetableHoursForUpload(normalizedRow, type, hours);

    if (subject && timetableHours && type) {
      values.push([
        department,
        year,
        semester,
        subject,
        timetableHours,
        type,
        faculty
      ]);
      continue;
    }

    const courseName = getCellValue(normalizedRow, ["course", "subject", "coursetitle", "name"]);
    if (!courseName) continue;

    const derivedEntries = [
      {
        name: courseName,
        hours: Number(getCellValue(normalizedRow, ["theory", "lecture", "lectures", "l"])),
        type: "THEORY"
      },
      {
        name: `${courseName} Lab`,
        hours: Number(getCellValue(normalizedRow, ["practical", "lab", "practicals", "p"])),
        type: "LAB"
      },
      {
        name: `${courseName} Tutorial`,
        hours: Number(getCellValue(normalizedRow, ["tutorial", "tutorials", "t"])),
        type: "TUTORIAL"
      }
    ];

    for (const entry of derivedEntries) {
      if (!entry.hours) continue;

      values.push([
        department,
        year,
        semester,
        entry.name,
        entry.hours,
        entry.type,
        faculty
      ]);
    }
  }

  return values.filter(([, year, semester, name, hours]) => {
    return year && semester && name && Number.isFinite(hours) && hours > 0;
  });
}

const uploadSubjectsController = async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ message: "No file uploaded" });
    }

    const workbook = XLSX.read(req.file.buffer, { type: "buffer" });
    const sheet = workbook.Sheets[workbook.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json(sheet);
    const uploadDepartment = normalizeDepartment(req.body.department);
    const academicYear = normalizeAcademicYear(req.body.academicYear);

    if (!rows.length) {
      return res.status(400).json({ message: "Excel file empty" });
    }

    const values = normalizeUploadRows(rows, {
      department: uploadDepartment,
      year: Number(req.body.year) || null,
      semester: Number(req.body.semester) || null
    });
    const valuesWithDepartment = values.map((row) => [uploadDepartment, academicYear, ...row.slice(1)]);

    if (!valuesWithDepartment.length) {
      if (hasRowsMissingHours(rows)) {
        return res.status(400).json({
          message: "Some rows are missing weekly hours. Please fill the hours column before uploading."
        });
      }

      return res.status(400).json({
        message: "Excel columns did not match the expected format"
      });
    }

    const department = valuesWithDepartment[0][0];
    const year = valuesWithDepartment[0][2];
    const semester = valuesWithDepartment[0][3];
    const sql = `
      INSERT INTO subjects
      (department, academic_year, year, semester, name, hours_per_week, type, faculty)
      VALUES ?
    `;

    const deleteSql = "DELETE FROM subjects WHERE academic_year = ? AND department = ? AND year = ? AND semester = ?";

    // The old load sheet is only removed if the new one is stored.
    const result = await withTransaction(async (run) => {
      await run(deleteSql, [academicYear, department, year, semester]);
      return run(sql, [valuesWithDepartment]);
    });

    res.json({
      success: true,
      uploaded: result.affectedRows,
      academicYear
    });
  } catch (err) {
    console.error("UPLOAD ERROR:", err);
    res.status(500).json({ message: "Upload crashed" });
  }
};

const getSubjectsController = (req, res) => {
  const { year, semester } = req.query;
  const department = normalizeDepartment(req.query.department);
  const academicYear = normalizeAcademicYear(req.query.academicYear);

  if (!year || !semester) {
    return res.status(400).json({ message: "year & semester required" });
  }

  const sql = `
    SELECT name, hours_per_week AS hoursPerWeek, type, faculty
    FROM subjects
    WHERE academic_year = ? AND department = ? AND year = ? AND semester = ?
  `;

  db.query(sql, [academicYear, department, year, semester], (err, rows) => {
    if (err) {
      console.error(err);
      return res.status(500).json({ message: "Fetch failed" });
    }

    res.json({ success: true, academicYear, subjects: rows });
  });
};

// Lists the load sheets uploaded for one academic year (one per department/year/semester) for the admin dashboard.
const getLoadSheetsController = async (req, res) => {
  try {
    const academicYear = normalizeAcademicYear(req.query.academicYear);
    const rows = await query(`
      SELECT academic_year AS academicYear, department, year, semester, COUNT(*) AS subjectCount
      FROM subjects
      WHERE academic_year = ?
      GROUP BY academic_year, department, year, semester
      ORDER BY department, year, semester
    `, [academicYear]);

    res.json({ success: true, loadSheets: rows });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Could not load load sheets" });
  }
};

// Removes the uploaded load sheet for one class; saved timetables are left untouched.
const deleteSubjectsController = async (req, res) => {
  try {
    const { year, semester } = req.query;
    const department = normalizeDepartment(req.query.department);
    const academicYear = normalizeAcademicYear(req.query.academicYear);

    if (!year || !semester) {
      return res.status(400).json({ message: "year & semester required" });
    }

    const result = await query(
      "DELETE FROM subjects WHERE academic_year = ? AND department = ? AND year = ? AND semester = ?",
      [academicYear, department, year, semester]
    );

    res.json({ success: true, deleted: result.affectedRows });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Delete failed" });
  }
};

async function buildTimetableForSelection(academicYear, department, year, semester) {
  const subjectSql = `
    SELECT name, hours_per_week AS hoursPerWeek, type, faculty, is_major_minor, closes_day
    FROM subjects
    WHERE academic_year = ? AND department = ? AND year = ? AND semester = ?
  `;
  const uploadedSubjects = await query(subjectSql, [academicYear, department, year, semester]);

  if (!uploadedSubjects.length) {
    const error = new Error(`No load sheet uploaded for ${academicYear}. Upload this semester's load sheet first.`);
    error.statusCode = 400;
    throw error;
  }

  // Labs must be continuous 2 or 3 hour blocks; a lab whose hours cannot be split that way is reported.
  const unsplittableLabs = uploadedSubjects.filter((subject) => {
    return isLabLikeType(subject.type) && Number(subject.hoursPerWeek) > 0 && !splitLabHours(Number(subject.hoursPerWeek));
  });
  if (unsplittableLabs.length) {
    const error = new Error(
      `These labs cannot be split into continuous 2 or 3 hour blocks: ${unsplittableLabs.map((subject) => `${subject.name} (${subject.hoursPerWeek} h)`).join(", ")}. Correct the practical hours in the load sheet; no hours were changed.`
    );
    error.statusCode = 400;
    throw error;
  }

  const usesSingleLunchBreak = Number(year) === 1 && !department.startsWith("ME_");
  const sumHours = (list) => list.reduce((sum, subject) => sum + (Number(subject.hoursPerWeek) || 0), 0);
  // Monday to Saturday are all working days.
  const slotGrid = usesSingleLunchBreak
    ? generateFirstYearSlots({ includeSaturday: true })
    : generateEmptySlots({ includeSaturday: true });
  const classCapacity = slotGrid.filter((slot) => slot.type === "CLASS").length;

  const warnings = [];
  uploadedSubjects
    .filter((subject) => !splitFacultyNames(subject.faculty).length)
    .forEach((subject) => warnings.push(`${subject.name} has no faculty assigned in the load sheet.`));

  const lockedFacultyBookings = await getLockedFacultyBookings(academicYear, department, year, semester);
  const prepare = (options) => {
    const prepareWarnings = [];
    const subjects = prepareSubjectsForTimetable(uploadedSubjects, department, semester, { ...options, warnings: prepareWarnings });
    return subjects && { subjects, warnings: prepareWarnings };
  };
  // Lab hours divisible by three are totals across batches and rotate when the listed hours
  // overload the week, and always for first-year classes, whose three batches share every lab
  // block; every other lab runs in one parallel block per session.
  const rotatesLabs = sumHours(uploadedSubjects) > classCapacity || Number(year) === 1;
  if (Number(year) === 1) {
    uploadedSubjects
      .filter((subject) => isLabLikeType(subject.type) && Number(subject.hoursPerWeek) % 3 !== 0)
      .forEach((subject) => warnings.push(`${subject.name} has ${subject.hoursPerWeek} lab hours, which do not split across three batches, so it was not rotated with the other labs. List lab hours as the total for all three batches (e.g. 6 h for 2 h per batch).`));
  }
  const subjectVariants = [];
  for (let variant = 0; rotatesLabs; variant += 1) {
    const rotated = prepare({ rotateLabs: true, rotationVariant: variant });
    if (!rotated) break;
    subjectVariants.push(rotated);
  }
  for (let variant = 0; ; variant += 1) {
    const parallel = prepare({ parallelVariant: variant });
    if (!parallel) break;
    subjectVariants.push(parallel);
  }

  const buildAttempt = ({ subjects, warnings: prepareWarnings }) => {
    const totalWeeklyHours = sumHours(subjects);
    const labBlockCount = estimateLabBlockCount(subjects);

    return {
      subjects,
      warnings: prepareWarnings,
      totalWeeklyHours,
      options: {
        lockedFacultyBookings,
        department,
        year: Number(year),
        semester: Number(semester),
        labsInLaterHalfOnly: usesSingleLunchBreak,
        singleBreakSchedule: usesSingleLunchBreak,
        singleLabSessionPerWeek: !usesSingleLunchBreak,
        allowClassesAfterLab: totalWeeklyHours > 35 || rotatesLabs,
        includeSaturday: true,
        // Labs never run on Saturday, so distribute them across the five weekdays.
        maxLabsPerDay: Math.max(1, Math.ceil(labBlockCount / 5))
      }
    };
  };
  const attempts = subjectVariants.map(buildAttempt);
  const fitting = attempts.filter((attempt) => attempt.totalWeeklyHours <= classCapacity);

  if (!fitting.length) {
    const smallest = Math.min(...attempts.map((attempt) => attempt.totalWeeklyHours));
    const error = new Error(
      `The uploaded load needs at least ${smallest} class hours per week (parallel batch labs counted once), but Monday to Saturday has only ${classCapacity} teaching periods after breaks. Sheet total: ${sumHours(uploadedSubjects)} hours. Check whether rows were duplicated or lab hours are listed per batch; no subject hours were removed.`
    );
    error.statusCode = 400;
    throw error;
  }

  // Labs prefer the afternoons; morning labs are a fallback when the afternoons cannot hold them.
  const passes = [{}, { allowMorningLabs: true }];
  const searchEndsAt = Date.now() + 30000;
  let timetable = null;
  let chosen = null;

  for (const attempt of fitting) {
    for (const pass of passes) {
      const timeoutMs = Math.min(4000, searchEndsAt - Date.now());
      if (timeoutMs <= 0) break;
      timetable = generateTimetable(attempt.subjects, slotGrid, { ...attempt.options, ...pass, timeoutMs });
      if (timetable) break;
    }
    if (timetable) {
      chosen = attempt;
      break;
    }
  }

  if (!timetable) {
    const bottlenecks = findFacultyBottlenecks(fitting[0].subjects, slotGrid, lockedFacultyBookings);
    const error = new Error(
      `Could not generate a timetable that meets every constraint (${fitting[0].totalWeeklyHours} of ${classCapacity} periods needed; labs only on weekdays in continuous blocks; no faculty double-booking).${bottlenecks.length ? ` Faculty availability problems: ${bottlenecks.join(" ")}` : " Try freeing lab teachers in other saved timetables."}`
    );
    error.statusCode = 400;
    throw error;
  }

  const validation = validateTimetable(timetable, {
    singleLunchBreak: usesSingleLunchBreak,
    subjects: chosen.subjects,
    lockedFacultyBookings
  });
  if (!validation.valid) {
    const error = new Error(`Generated timetable failed validation: ${validation.errors.join(" ")}`);
    error.statusCode = 400;
    throw error;
  }

  return {
    timetable,
    report: {
      teachingPeriods: classCapacity,
      scheduledHours: chosen.totalWeeklyHours,
      sheetHours: sumHours(uploadedSubjects),
      freePeriods: classCapacity - chosen.totalWeeklyHours,
      labMode: chosen.subjects.some((subject) => subject.segmentBatches) ? "rotating batches" : "parallel batches",
      warnings: [...new Set([...warnings, ...chosen.warnings])]
    }
  };
}

const previewTimetableController = async (req, res) => {
  try {
    const { year, semester } = req.body;
    const department = normalizeDepartment(req.body.department);
    const academicYear = normalizeAcademicYear(req.body.academicYear);

    if (!year || !semester) {
      return res.status(400).json({ message: "year & semester required" });
    }

    const { timetable, report } = await buildTimetableForSelection(academicYear, department, year, semester);
    const savedSlots = timetable.filter((slot) => slot.subject && slot.subject !== "BREAK" && slot.subject !== "LUNCH");

    res.json({
      success: true,
      inserted: savedSlots.length,
      slots: timetable,
      report
    });
  } catch (err) {
    console.error(err);
    res.status(err.statusCode || 500).json({ message: err.message || "Preview failed" });
  }
};

const saveTimetableController = async (req, res) => {
  try {
    const { year, semester } = req.body;
    const department = normalizeDepartment(req.body.department);
    const academicYear = normalizeAcademicYear(req.body.academicYear);
    const previewSlots = Array.isArray(req.body.slots) ? req.body.slots : null;

    if (!year || !semester) {
      return res.status(400).json({ message: "year & semester required" });
    }

    const timetable = previewSlots && previewSlots.length
      ? previewSlots
      : (await buildTimetableForSelection(academicYear, department, year, semester)).timetable;

    // A preview may be stale (other classes saved since), so re-check it before replacing the saved timetable.
    const validation = validateTimetable(timetable, {
      singleLunchBreak: Number(year) === 1 && !department.startsWith("ME_"),
      lockedFacultyBookings: await getLockedFacultyBookings(academicYear, department, year, semester)
    });
    if (!validation.valid) {
      return res.status(400).json({ message: `Timetable not saved: ${validation.errors.join(" ")}`, errors: validation.errors });
    }
    const rowsToInsert = timetable
      .filter((slot) => slot.subject && slot.subject !== "BREAK" && slot.subject !== "LUNCH")
      .map((slot) => [
        academicYear, department, year, semester, slot.day, slot.time, slot.subject, slot.faculty || null,
        serializeBatches(slot.batches)
      ]);

    if (!rowsToInsert.length) {
      return res.status(400).json({ message: "No timetable slots to save" });
    }

    const result = await withTransaction(async (run) => {
      await run(
        "DELETE FROM timetable_slots WHERE academic_year = ? AND department = ? AND year = ? AND semester = ?",
        [academicYear, department, year, semester]
      );
      return run(
        `INSERT INTO timetable_slots (academic_year, department, year, semester, day, time, subject, faculty, batches) VALUES ?`,
        [rowsToInsert]
      );
    });

    res.json({ success: true, inserted: result.affectedRows, academicYear });
  } catch (err) {
    console.error(err);
    res.status(err.statusCode || 500).json({ message: err.message || "Save failed" });
  }
};

const generateTimetableController = saveTimetableController;

const getTimetableController = (req, res) => {
  const { year, semester } = req.query;
  const department = normalizeDepartment(req.query.department);
  const academicYear = normalizeAcademicYear(req.query.academicYear);
  const sql = `
    SELECT day, time, subject, faculty, batches
    FROM timetable_slots
    WHERE academic_year = ? AND department = ? AND year = ? AND semester = ?
    ORDER BY FIELD(day,'MON','TUE','WED','THU','FRI','SAT'), time
  `;

  db.query(sql, [academicYear, department, year, semester], (err, rows) => {
    if (err) {
      console.error(err);
      return res.status(500).json({ message: "Fetch failed" });
    }

    res.json({
      success: true,
      academicYear,
      slots: rows.map((row) => ({ ...row, batches: parseBatches(row.batches) }))
    });
  });
};

const getSavedTimetablesController = async (req, res) => {
  try {
    const filters = ["subject IS NOT NULL", "subject <> ''"];
    const params = [];

    if (req.query.academicYear) {
      filters.push("academic_year = ?");
      params.push(normalizeAcademicYear(req.query.academicYear));
    }

    const rows = await query(`
      SELECT academic_year AS academicYear, department, year, semester, COUNT(*) AS slotCount
      FROM timetable_slots
      WHERE ${filters.join(" AND ")}
      GROUP BY academic_year, department, year, semester
      ORDER BY academic_year DESC, department, year, semester
    `, params);

    res.json({ success: true, timetables: rows });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Could not load saved timetables" });
  }
};

// Removes one saved timetable (academic year + class); the uploaded load sheet is left untouched.
const deleteSavedTimetableController = async (req, res) => {
  try {
    const { year, semester } = req.query;
    const department = normalizeDepartment(req.query.department);

    if (!req.query.academicYear || !year || !semester) {
      return res.status(400).json({ message: "academicYear, year & semester required" });
    }

    const result = await query(
      "DELETE FROM timetable_slots WHERE academic_year = ? AND department = ? AND year = ? AND semester = ?",
      [normalizeAcademicYear(req.query.academicYear), department, year, semester]
    );

    res.json({ success: true, deleted: result.affectedRows });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Delete failed" });
  }
};

const getAcademicYearsController = async (_req, res) => {
  try {
    const current = getCurrentAcademicYear();
    const rows = await query("SELECT DISTINCT academic_year AS academicYear FROM timetable_slots");
    const years = new Set([
      shiftAcademicYear(current, -1),
      current,
      shiftAcademicYear(current, 1),
      ...rows.map((row) => row.academicYear)
    ]);

    res.json({ success: true, current, years: [...years].sort().reverse() });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Could not load academic years" });
  }
};

// Shows a teacher only the batch they take, e.g. "Operating Systems Lab (Batch B)".
function describeTeacherSubject(row, teachesFaculty) {
  const batches = parseBatches(row.batches);
  if (!batches) return row.subject;

  const ownBatches = batches.filter((batch) => teachesFaculty(batch.faculty));
  if (!ownBatches.length) return row.subject;

  const subjects = [...new Set(ownBatches.map((batch) => batch.subject || row.subject))].join(" / ");
  const labels = ownBatches.map((batch) => batch.batch).join(", ");
  return `${subjects} (Batch ${labels})`;
}

const getTeacherTimetableController = async (req, res) => {
  try {
    const facultyName = String(req.query.facultyName || "").trim();
    const academicYear = normalizeAcademicYear(req.query.academicYear);
    const semesterType = normalizeSemesterType(req.query.semesterType);

    if (!facultyName) {
      return res.status(400).json({ message: "facultyName required" });
    }

    const rows = await query(
      `SELECT department, year, semester, day, time, subject, faculty, batches
       FROM timetable_slots
       WHERE academic_year = ?
         AND MOD(semester, 2) = ?
         AND faculty IS NOT NULL
         AND subject IS NOT NULL
         AND subject <> ''
       ORDER BY FIELD(day,'MON','TUE','WED','THU','FRI','SAT'), time, department, year, semester`,
      [academicYear, semesterType === "odd" ? 1 : 0]
    );

    const teachesFaculty = (faculty) => {
      return splitFacultyNames(faculty).some((name) => facultyNamesMatch(name, facultyName));
    };
    const exactRows = rows
      .filter((row) => teachesFaculty(row.faculty))
      .map((row) => ({ ...row, subject: describeTeacherSubject(row, teachesFaculty) }));

    res.json({ success: true, academicYear, semesterType, slots: exactRows });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Could not load teacher timetable" });
  }
};

// A lab cell stands for its whole continuous block, so a swap always moves labs as complete blocks.
function findSwapBlock(rowAt, day, index, periodCount) {
  const row = rowAt(day, index);
  if (!row || normalizeType(null, row.subject) !== "LAB") return { start: index, length: 1 };

  let start = index;
  let end = index;
  while (start > 0 && rowAt(day, start - 1)?.subject === row.subject) start -= 1;
  while (end < periodCount - 1 && rowAt(day, end + 1)?.subject === row.subject) end += 1;
  return { start, length: end - start + 1 };
}

const swapSlotsController = async (req, res) => {
  try {
    const department = normalizeDepartment(req.body.department);
    const academicYear = normalizeAcademicYear(req.body.academicYear);
    const year = Number(req.body.year);
    const semester = Number(req.body.semester);
    const first = req.body.first || {};
    const second = req.body.second || {};

    if (!year || !semester || !first.day || !first.time || !second.day || !second.time) {
      return res.status(400).json({ message: "department, year, semester and two slots are required" });
    }

    if (first.day === second.day && first.time === second.time) {
      return res.status(400).json({ message: "Choose two different slots to swap" });
    }

    // A class can move into an empty cell, but only into a teaching period of this class's grid.
    const singleLunchBreak = year === 1 && !department.startsWith("ME_");
    const classPeriods = (singleLunchBreak ? FIRST_YEAR_PERIODS : PERIODS).filter((period) => period.type === "CLASS");
    const periodIndex = (slot) => (DAYS.includes(slot.day) ? classPeriods.findIndex((period) => period.time === slot.time) : -1);
    const firstIndex = periodIndex(first);
    const secondIndex = periodIndex(second);
    if (firstIndex < 0 || secondIndex < 0) {
      return res.status(400).json({ message: "Classes can only be moved into teaching periods, not breaks" });
    }

    const rows = await query(
      `SELECT id, day, time, subject, faculty
       FROM timetable_slots
       WHERE academic_year = ? AND department = ? AND year = ? AND semester = ?`,
      [academicYear, department, year, semester]
    );
    const rowAt = (day, index) => rows.find((row) => row.day === day && row.time === classPeriods[index]?.time);

    if (!rowAt(first.day, firstIndex) && !rowAt(second.day, secondIndex)) {
      return res.status(400).json({ message: "Select at least one slot that has a class" });
    }

    const firstBlock = findSwapBlock(rowAt, first.day, firstIndex, classPeriods.length);
    const secondBlock = findSwapBlock(rowAt, second.day, secondIndex, classPeriods.length);
    const length = Math.max(firstBlock.length, secondBlock.length);

    if (firstBlock.start + length > classPeriods.length || secondBlock.start + length > classPeriods.length) {
      return res.status(400).json({ message: `This ${length}-hour lab block does not fit there. Pick a slot with ${length} periods left in the day.` });
    }
    if (first.day === second.day && firstBlock.start < secondBlock.start + length && secondBlock.start < firstBlock.start + length) {
      return res.status(400).json({ message: "The selected slot is inside the lab block being moved. Pick a slot outside it." });
    }

    const moves = [];
    for (let offset = 0; offset < length; offset += 1) {
      const firstRow = rowAt(first.day, firstBlock.start + offset);
      const secondRow = rowAt(second.day, secondBlock.start + offset);
      if (firstRow) moves.push({ row: firstRow, day: second.day, time: classPeriods[secondBlock.start + offset].time });
      if (secondRow) moves.push({ row: secondRow, day: first.day, time: classPeriods[firstBlock.start + offset].time });
    }

    // Block the swap if it creates a problem the timetable did not already have, e.g. a split lab or a Saturday lab.
    const movesById = new Map(moves.map((move) => [move.row.id, move]));
    const rearranged = rows.map((row) => (movesById.has(row.id) ? { ...row, day: movesById.get(row.id).day, time: movesById.get(row.id).time } : row));
    const existingErrors = new Set(validateTimetable(rows, { singleLunchBreak }).errors);
    const newErrors = validateTimetable(rearranged, { singleLunchBreak }).errors.filter((error) => !existingErrors.has(error));
    if (newErrors.length) {
      return res.status(400).json({ message: `Swap blocked: ${newErrors.join(" ")}` });
    }

    const conflicts = await findSwapFacultyConflicts(
      academicYear,
      department,
      year,
      semester,
      moves.map((move) => ({ ...move.row, day: move.day, time: move.time }))
    );

    if (conflicts.length) {
      const details = conflicts
        .map((row) => `${row.faculty} teaches ${row.subject} (${row.department}, Year ${row.year}, Sem ${row.semester}) on ${row.day} ${row.time}`)
        .filter((detail, index, list) => list.indexOf(detail) === index);
      return res.status(409).json({
        message: `Swap blocked because it creates a faculty clash: ${details.join("; ")}`,
        conflicts
      });
    }

    // Park the moved rows first so no two rows share a cell mid-swap, all in one transaction.
    await withTransaction(async (run) => {
      for (const move of moves) {
        await run("UPDATE timetable_slots SET day = ?, time = ? WHERE id = ?", ["__TEMP__", `__TEMP__${move.row.id}`, move.row.id]);
      }
      for (const move of moves) {
        await run("UPDATE timetable_slots SET day = ?, time = ? WHERE id = ?", [move.day, move.time, move.row.id]);
      }
    });

    res.json({
      success: true,
      message: length > 1 ? `Moved the ${length}-hour lab block.` : moves.length === 1 ? "Class moved." : "Slots swapped."
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Swap failed" });
  }
};

const getFacultyAvailabilityController = async (req, res) => {
  try {
    const department = normalizeDepartment(req.query.department);
    const day = String(req.query.day || "").trim().toUpperCase();
    const time = String(req.query.time || "").trim();
    const year = req.query.year ? Number(req.query.year) : null;
    const semester = req.query.semester ? Number(req.query.semester) : null;
    const academicYear = normalizeAcademicYear(req.query.academicYear);

    if (!day || !time) {
      return res.status(400).json({ message: "day & time required" });
    }

    const numericSemester = Number(semester);
    const facultySqlParts = [
      "SELECT DISTINCT faculty",
      "FROM subjects",
      "WHERE academic_year = ?",
      "AND faculty IS NOT NULL",
      "AND faculty <> ''"
    ];
    const facultyParams = [academicYear];

    if (department !== "SCIENCE_HUMANITIES" && numericSemester > 2) {
      if (["COMP", "COMP1", "COMP2"].includes(department)) {
        facultySqlParts.push("AND department IN ('COMP', 'COMP1', 'COMP2')");
      } else {
        facultySqlParts.push("AND department = ?");
        facultyParams.push(department);
      }
    }

    if (numericSemester > 2) {
      facultySqlParts.push("AND semester BETWEEN 3 AND 8");
    }

    const scope = buildClashScopeWhere(department, numericSemester || semester);
    const busySql = `
      SELECT faculty, time
      FROM timetable_slots
      WHERE academic_year = ?
        AND day = ?
        AND faculty IS NOT NULL
        AND faculty <> ''
        AND ${scope.where}
    `;

    const [facultyRows, busyRows] = await Promise.all([
      query(facultySqlParts.join(" "), facultyParams),
      query(busySql, [academicYear, day, ...scope.params])
    ]);

    const busyFaculty = new Set(
      busyRows.filter((row) => timeRangesOverlap(row.time, time)).flatMap((row) => splitFacultyNames(row.faculty).map(normalizeFacultyName))
    );
    const availableFaculty = [...new Set(facultyRows.flatMap((row) => splitFacultyNames(row.faculty)))]
      .filter((faculty) => !busyFaculty.has(normalizeFacultyName(faculty)))
      .sort((left, right) => left.localeCompare(right));

    res.json({ success: true, availableFaculty });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Faculty availability lookup failed" });
  }
};

async function ensureFacultyRequestsTable() {
  await query(`
    CREATE TABLE IF NOT EXISTS faculty_requests (
      id INT AUTO_INCREMENT PRIMARY KEY,
      requester_name VARCHAR(100) NOT NULL,
      requester_faculty VARCHAR(100) NOT NULL,
      department VARCHAR(40) NOT NULL,
      year INT NULL,
      semester INT NULL,
      request_date DATE NULL,
      day VARCHAR(10) NOT NULL,
      time VARCHAR(20) NOT NULL,
      subject VARCHAR(150) NOT NULL,
      reason TEXT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'OPEN',
      responder_name VARCHAR(100) NULL,
      responder_faculty VARCHAR(100) NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )
  `);

  try {
    await query("ALTER TABLE faculty_requests ADD COLUMN request_date DATE NULL AFTER semester");
  } catch (err) {
    if (err.code !== "ER_DUP_FIELDNAME") {
      throw err;
    }
  }
}

const createFacultyRequestController = async (req, res) => {
  try {
    await ensureFacultyRequestsTable();

    const requesterName = String(req.body.requesterName || "").trim();
    const requesterFaculty = String(req.body.requesterFaculty || "").trim();
    const department = normalizeDepartment(req.body.department);
    const year = req.body.year ? Number(req.body.year) : null;
    const semester = req.body.semester ? Number(req.body.semester) : null;
    const requestDate = String(req.body.requestDate || req.body.request_date || "").trim() || null;
    const day = String(req.body.day || "").trim().toUpperCase();
    const time = String(req.body.time || "").trim();
    const subject = String(req.body.subject || "").trim();
    const reason = String(req.body.reason || "").trim() || null;

    if (!requesterName || !requesterFaculty || !requestDate || !day || !time || !subject) {
      return res.status(400).json({
        message: "requester, date, day, time and subject are required"
      });
    }

    const result = await query(
      `INSERT INTO faculty_requests
       (requester_name, requester_faculty, department, year, semester, request_date, day, time, subject, reason)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [requesterName, requesterFaculty, department, year, semester, requestDate, day, time, subject, reason]
    );

    res.json({ success: true, id: result.insertId });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Could not send faculty request" });
  }
};

const getFacultyRequestsController = async (req, res) => {
  try {
    await ensureFacultyRequestsTable();

    const facultyName = String(req.query.facultyName || "").trim();
    const rows = await query(`
      SELECT id, requester_name AS requesterName, requester_faculty AS requesterFaculty,
             department, year, semester, DATE_FORMAT(request_date, '%Y-%m-%d') AS requestDate,
             day, time, subject, reason, status,
             responder_name AS responderName, responder_faculty AS responderFaculty,
             created_at AS createdAt, updated_at AS updatedAt
      FROM faculty_requests
      WHERE request_date IS NOT NULL
      ORDER BY FIELD(status, 'OPEN', 'ACCEPTED', 'DECLINED'), created_at DESC
    `);

    res.json({
      success: true,
      openRequests: rows.filter((request) => {
        const isOwnRequest = facultyName && facultyNamesMatch(request.requesterFaculty, facultyName);
        const requestDay = String(request.requestDate).slice(0, 10);
        const now = new Date();
        const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
        return request.status === "OPEN" && !isOwnRequest && requestDay >= today;
      }),
      myRequests: rows.filter((request) => {
        return facultyName && facultyNamesMatch(request.requesterFaculty, facultyName);
      }),
      requests: rows
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Could not load faculty requests" });
  }
};

const acceptFacultyRequestController = async (req, res) => {
  try {
    await ensureFacultyRequestsTable();

    const requestId = Number(req.params.id);
    const responderName = String(req.body.responderName || "").trim();
    const responderFaculty = String(req.body.responderFaculty || "").trim();

    if (!requestId || !responderName || !responderFaculty) {
      return res.status(400).json({ message: "request id and responder are required" });
    }

    const result = await query(
      `UPDATE faculty_requests
       SET status = 'ACCEPTED', responder_name = ?, responder_faculty = ?
       WHERE id = ? AND status = 'OPEN'`,
      [responderName, responderFaculty, requestId]
    );

    if (!result.affectedRows) {
      return res.status(409).json({ message: "Request is no longer open" });
    }

    res.json({ success: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Could not accept request" });
  }
};

async function ensureAttendanceTables() {
  await query(`
    CREATE TABLE IF NOT EXISTS students (
      id INT AUTO_INCREMENT PRIMARY KEY,
      department VARCHAR(40) NOT NULL,
      academic_year VARCHAR(9) NOT NULL,
      year INT NULL,
      semester INT NOT NULL,
      roll_number VARCHAR(50) NULL,
      student_name VARCHAR(180) NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await query(`
    CREATE TABLE IF NOT EXISTS attendance_records (
      id INT AUTO_INCREMENT PRIMARY KEY,
      department VARCHAR(40) NOT NULL,
      academic_year VARCHAR(9) NOT NULL,
      year INT NULL,
      semester INT NOT NULL,
      attendance_date DATE NOT NULL,
      day VARCHAR(10) NOT NULL,
      time VARCHAR(20) NOT NULL,
      subject VARCHAR(180) NOT NULL,
      faculty VARCHAR(180) NULL,
      roll_number VARCHAR(50) NULL,
      student_name VARCHAR(180) NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'PRESENT',
      marked_by VARCHAR(180) NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )
  `);
}

function normalizeStudentRows(rows, defaults) {
  return rows
    .map((row) => {
      const normalizedRow = normalizeRowKeys(row);
      const rollNumber = String(getCellValue(normalizedRow, [
        "roll_number",
        "roll number",
        "roll no",
        "rollno",
        "seat no",
        "student id",
        "id"
      ]) || "").trim();
      const studentName = String(getCellValue(normalizedRow, [
        "student_name",
        "student name",
        "name",
        "student"
      ]) || "").trim();
      return {
        department: defaults.department,
        year: defaults.year,
        semester: defaults.semester,
        rollNumber,
        studentName
      };
    })
    .filter((student) => student.studentName);
}

const uploadStudentsController = async (req, res) => {
  try {
    await ensureAttendanceTables();

    if (!req.file) {
      return res.status(400).json({ message: "Student Excel file is required" });
    }

    const department = normalizeDepartment(req.body.department);
    const academicYear = normalizeAcademicYear(req.body.academicYear);
    const year = req.body.year ? Number(req.body.year) : inferYearFromSemester(req.body.semester);
    const semester = normalizeSemesterValue(req.body.semester);

    if (!semester) {
      return res.status(400).json({ message: "semester is required" });
    }

    const workbook = XLSX.read(req.file.buffer, { type: "buffer" });
    const firstSheet = workbook.SheetNames[0];
    const rows = XLSX.utils.sheet_to_json(workbook.Sheets[firstSheet], { defval: "" });
    const students = normalizeStudentRows(rows, { department, year, semester });

    if (!students.length) {
      return res.status(400).json({ message: "No student rows found. Use columns like Roll Number and Student Name." });
    }

    await withTransaction(async (run) => {
      await run(
        "DELETE FROM students WHERE academic_year = ? AND department = ? AND year <=> ? AND semester = ?",
        [academicYear, department, year || null, semester]
      );

      for (const student of students) {
        await run(
          `INSERT INTO students (department, academic_year, year, semester, roll_number, student_name)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [
            student.department,
            academicYear,
            student.year || year || null,
            student.semester || semester,
            student.rollNumber,
            student.studentName
          ]
        );
      }
    });

    res.json({ success: true, count: students.length });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Could not upload student list" });
  }
};

const getStudentsController = async (req, res) => {
  try {
    await ensureAttendanceTables();

    const department = normalizeDepartment(req.query.department);
    const academicYear = normalizeAcademicYear(req.query.academicYear);
    const year = req.query.year ? Number(req.query.year) : null;
    const semester = normalizeSemesterValue(req.query.semester);

    const rows = await query(
      `SELECT roll_number AS rollNumber, student_name AS studentName
       FROM students
       WHERE academic_year = ? AND department = ? AND year <=> ? AND semester = ?
       ORDER BY roll_number, student_name`,
      [academicYear, department, year, semester]
    );

    res.json({ success: true, students: rows });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Could not load students" });
  }
};

const getAttendanceController = async (req, res) => {
  try {
    await ensureAttendanceTables();

    const department = normalizeDepartment(req.query.department);
    const academicYear = normalizeAcademicYear(req.query.academicYear);
    const year = req.query.year ? Number(req.query.year) : null;
    const semester = normalizeSemesterValue(req.query.semester);
    const attendanceDate = String(req.query.attendanceDate || req.query.date || "").trim();
    const day = String(req.query.day || "").trim().toUpperCase();
    const time = String(req.query.time || "").trim();
    const subject = String(req.query.subject || "").trim();

    if (!attendanceDate || !semester || !day || !time || !subject) {
      return res.json({ success: true, records: [] });
    }

    const rows = await query(
      `SELECT roll_number AS rollNumber, student_name AS studentName, status
       FROM attendance_records
       WHERE academic_year = ? AND department = ? AND year <=> ? AND semester = ?
         AND attendance_date = ? AND day = ? AND time = ? AND subject = ?
       ORDER BY roll_number, student_name`,
      [academicYear, department, year, semester, attendanceDate, day, time, subject]
    );

    res.json({ success: true, records: rows });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Could not load attendance" });
  }
};

const saveAttendanceController = async (req, res) => {
  try {
    await ensureAttendanceTables();

    const department = normalizeDepartment(req.body.department);
    const academicYear = normalizeAcademicYear(req.body.academicYear);
    const year = req.body.year ? Number(req.body.year) : null;
    const semester = normalizeSemesterValue(req.body.semester);
    const attendanceDate = String(req.body.attendanceDate || req.body.date || "").trim();
    const day = String(req.body.day || "").trim().toUpperCase();
    const time = String(req.body.time || "").trim();
    const subject = String(req.body.subject || "").trim();
    const faculty = String(req.body.faculty || "").trim();
    const markedBy = String(req.body.markedBy || "").trim();
    const records = Array.isArray(req.body.records) ? req.body.records : [];

    if (!semester || !attendanceDate || !day || !time || !subject || !records.length) {
      return res.status(400).json({ message: "Attendance date, slot, subject, and student records are required" });
    }

    await withTransaction(async (run) => {
      await run(
        `DELETE FROM attendance_records
         WHERE academic_year = ? AND department = ? AND year <=> ? AND semester = ?
           AND attendance_date = ? AND day = ? AND time = ? AND subject = ?`,
        [academicYear, department, year, semester, attendanceDate, day, time, subject]
      );

      for (const record of records) {
        const studentName = String(record.studentName || "").trim();
        if (!studentName) continue;

        await run(
          `INSERT INTO attendance_records
           (department, academic_year, year, semester, attendance_date, day, time, subject, faculty, roll_number, student_name, status, marked_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            department,
            academicYear,
            year,
            semester,
            attendanceDate,
            day,
            time,
            subject,
            faculty,
            String(record.rollNumber || "").trim(),
            studentName,
            String(record.status || "PRESENT").toUpperCase() === "ABSENT" ? "ABSENT" : "PRESENT",
            markedBy
          ]
        );
      }
    });

    res.json({ success: true, count: records.length });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Could not save attendance" });
  }
};

const getAttendanceSummaryController = async (req, res) => {
  try {
    await ensureAttendanceTables();

    const department = normalizeDepartment(req.query.department);
    const academicYear = normalizeAcademicYear(req.query.academicYear);
    const year = req.query.year ? Number(req.query.year) : null;
    const semester = normalizeSemesterValue(req.query.semester);

    if (!semester) {
      return res.status(400).json({ message: "department, year and semester are required" });
    }

    const totalRows = await query(
      `SELECT COUNT(DISTINCT CONCAT(attendance_date, '|', day, '|', time, '|', subject)) AS totalConducted
       FROM attendance_records
       WHERE academic_year = ? AND department = ? AND year <=> ? AND semester = ?`,
      [academicYear, department, year, semester]
    );
    const totalConducted = Number(totalRows[0]?.totalConducted || 0);

    const studentRows = await query(
      `SELECT roll_number AS rollNumber, student_name AS studentName
       FROM students
       WHERE academic_year = ? AND department = ? AND year <=> ? AND semester = ?
       ORDER BY roll_number, student_name`,
      [academicYear, department, year, semester]
    );

    const attendanceRows = await query(
      `SELECT roll_number AS rollNumber, student_name AS studentName,
              SUM(CASE WHEN status = 'PRESENT' THEN 1 ELSE 0 END) AS attended,
              COUNT(*) AS recorded
       FROM attendance_records
       WHERE academic_year = ? AND department = ? AND year <=> ? AND semester = ?
       GROUP BY roll_number, student_name
       ORDER BY roll_number, student_name`,
      [academicYear, department, year, semester]
    );

    const attendanceByStudent = new Map(attendanceRows.map((row) => [
      `${row.rollNumber || ""}-${row.studentName || ""}`,
      {
        attended: Number(row.attended || 0),
        recorded: Number(row.recorded || 0)
      }
    ]));
    const mergedStudents = new Map();

    studentRows.forEach((student) => {
      mergedStudents.set(`${student.rollNumber || ""}-${student.studentName || ""}`, student);
    });
    attendanceRows.forEach((student) => {
      mergedStudents.set(`${student.rollNumber || ""}-${student.studentName || ""}`, {
        rollNumber: student.rollNumber,
        studentName: student.studentName
      });
    });

    const summary = [...mergedStudents.values()].map((student) => {
      const key = `${student.rollNumber || ""}-${student.studentName || ""}`;
      const attendance = attendanceByStudent.get(key) || { attended: 0, recorded: 0 };
      const percentage = totalConducted
        ? Number(((attendance.attended / totalConducted) * 100).toFixed(2))
        : 0;

      return {
        rollNumber: student.rollNumber,
        studentName: student.studentName,
        attended: attendance.attended,
        totalConducted,
        recorded: attendance.recorded,
        percentage
      };
    });

    res.json({
      success: true,
      totalConducted,
      students: summary
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Could not calculate attendance summary" });
  }
};

module.exports = {
  uploadSubjectsController,
  getSubjectsController,
  deleteSubjectsController,
  getLoadSheetsController,
  previewTimetableController,
  saveTimetableController,
  generateTimetableController,
  getTimetableController,
  getSavedTimetablesController,
  deleteSavedTimetableController,
  getAcademicYearsController,
  getTeacherTimetableController,
  swapSlotsController,
  getFacultyAvailabilityController,
  createFacultyRequestController,
  getFacultyRequestsController,
  acceptFacultyRequestController,
  uploadStudentsController,
  getStudentsController,
  getAttendanceController,
  saveAttendanceController,
  getAttendanceSummaryController
};
