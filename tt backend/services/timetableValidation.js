const { normalizeType, getBookingKeys, splitFacultyNames, PERIODS, FIRST_YEAR_PERIODS } = require("./slotEngine");

const DAYS = ["MON", "TUE", "WED", "THU", "FRI", "SAT"];

function isTeaching(slot) {
  return slot.subject && !["BREAK", "LUNCH"].includes(String(slot.subject).toUpperCase());
}

function lockedKeySet(lockedFacultyBookings = []) {
  return new Set(lockedFacultyBookings.flatMap((booking) => {
    const [faculty, day, time] = String(booking).split("__");
    return getBookingKeys(faculty, day, time);
  }));
}

// Checks a timetable grid before it is shown or saved. Errors block saving; warnings are reported.
// `subjects` (the prepared subjects) is optional: without it, weekly hours are not checked.
function validateTimetable(slots, { singleLunchBreak = false, subjects = null, lockedFacultyBookings = [] } = {}) {
  const errors = [];
  const periods = singleLunchBreak ? FIRST_YEAR_PERIODS : PERIODS;
  const periodByTime = new Map(periods.map((period) => [period.time, period]));
  const teaching = slots.filter(isTeaching);

  // Breaks and unknown periods.
  for (const slot of teaching) {
    const period = periodByTime.get(slot.time);
    if (!period) {
      errors.push(`${slot.subject} on ${slot.day} ${slot.time} is not a valid period for this year.`);
    } else if (period.type !== "CLASS") {
      errors.push(`${slot.subject} is scheduled during the ${period.type.toLowerCase()} on ${slot.day} ${slot.time}.`);
    }
  }

  // One class can hold only one session per period.
  const seen = new Map();
  for (const slot of teaching) {
    const key = `${slot.day}__${slot.time}`;
    if (seen.has(key)) errors.push(`${slot.day} ${slot.time} has two sessions: ${seen.get(key)} and ${slot.subject}.`);
    seen.set(key, slot.subject);
  }

  // Faculty clashes with timetables already saved for other classes.
  const locked = lockedKeySet(lockedFacultyBookings);
  for (const slot of teaching) {
    for (const faculty of splitFacultyNames(slot.faculty)) {
      if (getBookingKeys(faculty, slot.day, slot.time).some((key) => locked.has(key))) {
        errors.push(`${faculty} is already teaching another class on ${slot.day} ${slot.time} (${slot.subject}).`);
      }
    }
  }

  // Labs: continuous 2-3 hour blocks, never on Saturday.
  for (const day of DAYS) {
    const daySlots = teaching
      .filter((slot) => slot.day === day && normalizeType(slot.type, slot.subject) === "LAB")
      .map((slot) => ({ ...slot, classIndex: periodByTime.get(slot.time)?.classIndex }))
      .filter((slot) => slot.classIndex !== undefined && slot.classIndex !== null)
      .sort((left, right) => left.classIndex - right.classIndex);
    const runs = [];
    for (const slot of daySlots) {
      const last = runs[runs.length - 1];
      if (last && last.subject === slot.subject && last.end === slot.classIndex - 1) last.end = slot.classIndex;
      else runs.push({ subject: slot.subject, start: slot.classIndex, end: slot.classIndex });
    }
    for (const run of runs) {
      const length = run.end - run.start + 1;
      if (length < 2) errors.push(`${run.subject} on ${day} is a single lab period; labs must be continuous 2 or 3 hour blocks.`);
    }
    if (day === "SAT" && runs.length) errors.push(`Lab ${runs[0].subject} is scheduled on Saturday.`);
  }

  // Weekly hours for every prepared subject.
  if (subjects) {
    const expected = new Map();
    subjects.forEach((subject) => {
      const name = String(subject.name);
      expected.set(name, (expected.get(name) || 0) + (Number(subject.hoursPerWeek) || 0));
    });
    const actual = new Map();
    teaching.forEach((slot) => actual.set(slot.subject, (actual.get(slot.subject) || 0) + 1));
    for (const [name, hours] of expected) {
      const placed = actual.get(name) || 0;
      if (hours > 0 && placed !== hours) errors.push(`${name}: ${placed} of ${hours} weekly hours scheduled.`);
    }
  }

  return { valid: !errors.length, errors: [...new Set(errors)] };
}

// Finds subjects whose teachers do not have enough free class periods left in the week.
function findFacultyBottlenecks(subjects, slotGrid, lockedFacultyBookings = []) {
  const locked = lockedKeySet(lockedFacultyBookings);
  const classSlots = slotGrid.filter((slot) => slot.type === "CLASS");
  const problems = [];

  for (const subject of subjects) {
    const faculty = splitFacultyNames(subject.faculty);
    if (!faculty.length) continue;
    const freeSlots = classSlots.filter((slot) => {
      return faculty.every((name) => getBookingKeys(name, slot.day, slot.time).every((key) => !locked.has(key)));
    }).length;
    const hours = Number(subject.hoursPerWeek) || 0;
    if (freeSlots < hours) {
      problems.push(`${subject.name}: needs ${hours} periods but its teachers (${subject.faculty}) are free together in only ${freeSlots}.`);
    }
  }

  return problems;
}

module.exports = { validateTimetable, findFacultyBottlenecks };
