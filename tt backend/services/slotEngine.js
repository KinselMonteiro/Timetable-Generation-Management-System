const DAYS = ["MON", "TUE", "WED", "THU", "FRI", "SAT"];
const PERIODS = [
  { time: "09:00-10:00", type: "CLASS", classIndex: 0 },
  { time: "10:00-11:00", type: "CLASS", classIndex: 1 },
  { time: "11:00-11:15", type: "BREAK", classIndex: null },
  { time: "11:15-12:15", type: "CLASS", classIndex: 2 },
  { time: "12:15-13:15", type: "CLASS", classIndex: 3 },
  { time: "13:15-14:00", type: "LUNCH", classIndex: null },
  { time: "14:00-15:00", type: "CLASS", classIndex: 4 },
  { time: "15:00-16:00", type: "CLASS", classIndex: 5 },
  { time: "16:00-17:00", type: "CLASS", classIndex: 6 }
];
const FIRST_YEAR_PERIODS = [
  { time: "09:00-10:00", type: "CLASS", classIndex: 0 },
  { time: "10:00-11:00", type: "CLASS", classIndex: 1 },
  { time: "11:00-12:00", type: "CLASS", classIndex: 2 },
  { time: "12:00-13:00", type: "LUNCH", classIndex: null },
  { time: "13:00-14:00", type: "CLASS", classIndex: 3 },
  { time: "14:00-15:00", type: "CLASS", classIndex: 4 },
  { time: "15:00-16:00", type: "CLASS", classIndex: 5 },
  { time: "16:00-17:00", type: "CLASS", classIndex: 6 }
];
const LAB_START_TIMES_BY_DURATION = {
  2: new Set(["11:15-12:15", "13:00-14:00", "14:00-15:00", "15:00-16:00"]),
  3: new Set(["13:00-14:00", "14:00-15:00"])
};

// GATE, Entrepreneurship and similar low-hour courses are preferred on Saturdays.
const LIGHT_SUBJECT_PATTERN = /\b(gate|entrepreneur\w*|aptitude|soft skills?|seminar|value education|environmental|constitution|ethics|yoga|sports|mentoring|communication skills?)\b/i;
const LIGHT_SUBJECT_MAX_HOURS = 2;

function isLightSubject(subject) {
  return LIGHT_SUBJECT_PATTERN.test(String(subject.name || ""))
    || (Number(subject.hoursPerWeek) || 0) <= LIGHT_SUBJECT_MAX_HOURS;
}

let searchDeadline = 0;

function setSearchDeadline(timeoutMs) {
  searchDeadline = timeoutMs ? Date.now() + timeoutMs : 0;
}

function isSearchTimedOut() {
  return searchDeadline > 0 && Date.now() > searchDeadline;
}

function generateEmptySlots(options = {}) {
  const includeSaturday = Boolean(options.includeSaturday);
  const slots = [];

  for (const day of DAYS) {
    for (const period of PERIODS) {
      if (day === "SAT" && !includeSaturday) continue;

      slots.push({
        day,
        time: period.time,
        type: period.type,
        classIndex: period.classIndex,
        subject: period.type === "BREAK" ? "BREAK" : period.type === "LUNCH" ? "LUNCH" : null,
        faculty: null
      });
    }
  }

  return slots;
}

function generateSlotsFromPeriods(periods, options = {}) {
  const includeSaturday = Boolean(options.includeSaturday);
  const slots = [];

  for (const day of DAYS) {
    for (const period of periods) {
      if (day === "SAT" && !includeSaturday) continue;

      slots.push({
        day,
        time: period.time,
        type: period.type,
        classIndex: period.classIndex,
        subject: period.type === "BREAK" ? "BREAK" : period.type === "LUNCH" ? "LUNCH" : null,
        faculty: null
      });
    }
  }

  return slots;
}

function generateFirstYearSlots(options = {}) {
  return generateSlotsFromPeriods(FIRST_YEAR_PERIODS, options);
}

function normalizeType(type, name) {
  const typeValue = String(type || "").trim().toUpperCase();
  const nameValue = String(name || "").trim().toUpperCase();

  // Older uploads may have stored Project Management as PROJECT because of its
  // name, even though it is an ordinary theory course (or a lab).
  if (nameValue.includes("PROJECT MANAGEMENT")) {
    return nameValue.includes("LAB") ? "LAB" : "THEORY";
  }
  if (typeValue.includes("WORKSHOP") || nameValue.includes("WORKSHOP")) return "LAB";
  if (typeValue.includes("LAB") || typeValue.includes("PRACTICAL") || nameValue.includes("LAB")) return "LAB";
  if (typeValue.includes("PROJECT")) return "PROJECT";
  if (typeValue.includes("THEORY")) return "THEORY";
  if (nameValue.includes("PROJECT")) return "PROJECT";
  if (typeValue.includes("TUTORIAL") || nameValue.includes("TUTORIAL")) return "TUTORIAL";
  if (typeValue.includes("MAJOR") || typeValue.includes("MINOR") || nameValue.includes("MAJOR") || nameValue.includes("MINOR")) return "MAJOR_MINOR";

  return "THEORY";
}

function normalizeSubjects(subjects) {
  return subjects
    .map((subject, index) => {
      const type = normalizeType(subject.type, subject.name);
      const nameValue = String(subject.name || "").toLowerCase();
      const usesClosingPlacement = nameValue.includes("major")
        || nameValue.includes("minor")
        || nameValue.includes("honor")
        || nameValue.includes("honour");

      return {
        key: `${subject.name}::${subject.faculty || "NA"}::${index}`,
        name: subject.name,
        faculty: subject.faculty || null,
        hoursPerWeek: Number(subject.hoursPerWeek) || 0,
        type,
        isLab: type === "LAB",
        isProject: type === "PROJECT",
        isMajorMinor: Boolean(subject.is_major_minor) || type === "MAJOR_MINOR" || usesClosingPlacement,
        closesDay: Boolean(subject.closes_day) || usesClosingPlacement,
        saturdayOnly: Boolean(subject.saturdayOnly),
        isLight: type !== "LAB" && isLightSubject(subject),
        batches: subject.batches || null,
        segmentBatches: subject.segmentBatches || null,
        labBlockHours: Number(subject.labBlockHours) || null
      };
    })
    .filter((subject) => subject.hoursPerWeek > 0);
}

function buildClassSlotsByDay(slots) {
  return DAYS.reduce((result, day) => {
    result[day] = slots
      .filter((slot) => slot.day === day && slot.type === "CLASS")
      .sort((left, right) => left.classIndex - right.classIndex);
    return result;
  }, {});
}

// Converts "HH:MM-HH:MM" into [startMinute, endMinute].
function parseTimeRange(time) {
  const match = String(time || "").match(/(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})/);
  if (!match) return null;
  return [Number(match[1]) * 60 + Number(match[2]), Number(match[3]) * 60 + Number(match[4])];
}

// First-year periods (e.g. 11:00-12:00) are offset from other years (11:15-12:15),
// so clashes are checked by overlapping time rather than identical period labels.
function timeRangesOverlap(left, right) {
  if (left === right) return true;
  const leftRange = parseTimeRange(left);
  const rightRange = parseTimeRange(right);
  if (!leftRange || !rightRange) return false;
  return leftRange[0] < rightRange[1] && rightRange[0] < leftRange[1];
}

const BOOKING_TICK_MINUTES = 15;

// One booking key per 15-minute tick, so overlapping periods share at least one key.
function getBookingKeys(faculty, day, time) {
  const range = parseTimeRange(time);
  const name = normalizeFacultyName(faculty);
  if (!range) return [`${name}__${day}__${time}`];

  const keys = [];
  for (let minute = range[0]; minute < range[1]; minute += BOOKING_TICK_MINUTES) {
    keys.push(`${name}__${day}__${Math.floor(minute / BOOKING_TICK_MINUTES)}`);
  }
  return keys;
}

function createState(options = {}) {
  const facultyBookings = new Set((options.lockedFacultyBookings || []).flatMap((booking) => {
    const [faculty, day, time] = String(booking).split("__");
    return getBookingKeys(faculty, day, time);
  }));

  return {
    options,
    assignments: new Map(),
    weeklyLabSubjects: new Set(),
    facultyBookings,
    subjectDayCounts: new Map(),
    firstSlotCounts: new Map(),
    dayState: DAYS.reduce((result, day) => {
      result[day] = {
        teachingCount: 0,
        usedClassIndices: new Set(),
        hasLab: false,
        labCount: 0,
        labStartIndex: null,
        labEndIndex: null,
        allowClosingMajorMinorAfterLab: false,
        closingSubjectKey: null,
        closingIsMajorMinor: false,
        closingStartIndex: null
      };
      return result;
    }, {})
  };
}

const MORNING_LAB_START_TIMES_BY_DURATION = {
  2: ["09:00-10:00", "10:00-11:00"],
  3: ["09:00-10:00"]
};

function getLabStartOptions(duration, state) {
  // Fallback for heavy rotating-lab loads that cannot fit into the afternoons alone.
  if (state.options.allowMorningLabs) {
    const afternoon = getLabStartOptions(duration, { options: { ...state.options, allowMorningLabs: false } });
    return new Set([...(MORNING_LAB_START_TIMES_BY_DURATION[duration] || []), ...(afternoon || [])]);
  }

  if (state.options.labsInLaterHalfOnly) {
    if (duration === 2) {
      return state.options.singleBreakSchedule
        ? new Set(["13:00-14:00", "14:00-15:00", "15:00-16:00"])
        : new Set(["11:15-12:15", "14:00-15:00", "15:00-16:00"]);
    }

    if (duration === 3) {
      return state.options.singleBreakSchedule
        ? new Set(["13:00-14:00", "14:00-15:00"])
        : new Set(["14:00-15:00"]);
    }
  }

  return LAB_START_TIMES_BY_DURATION[duration];
}

function getSubjectCountForDay(state, subjectKey, day) {
  return state.subjectDayCounts.get(subjectKey)?.get(day) || 0;
}

function incrementSubjectCount(state, subjectKey, day, delta) {
  const dayCounts = state.subjectDayCounts.get(subjectKey) || new Map();
  const nextValue = (dayCounts.get(day) || 0) + delta;

  if (nextValue <= 0) {
    dayCounts.delete(day);
  } else {
    dayCounts.set(day, nextValue);
  }

  if (dayCounts.size === 0) {
    state.subjectDayCounts.delete(subjectKey);
  } else {
    state.subjectDayCounts.set(subjectKey, dayCounts);
  }
}

function getTrackingKey(task) {
  return task.isLab && task.repeatGroupKey ? task.repeatGroupKey : task.subjectKey;
}

function countGaps(indices) {
  if (!indices.length) return 0;
  const sorted = [...indices].sort((left, right) => left - right);
  return (sorted[sorted.length - 1] - sorted[0] + 1) - sorted.length;
}

function splitFacultyNames(faculty) {
  return String(faculty || "")
    .split(/\s*(?:\/|,|&|\band\b)\s*/i)
    .map((name) => name.trim())
    .filter(Boolean);
}

function normalizeFacultyName(faculty) {
  return String(faculty || "")
    .trim()
    .toLowerCase()
    .replace(/^(dr|mr|mrs|ms|prof|asst\.? prof)\.?\s+/i, "")
    .replace(/[’']/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ");
}

function facultyNamesMatch(left, right) {
  const first = normalizeFacultyName(left);
  const second = normalizeFacultyName(right);
  if (!first || !second) return false;
  if (first === second) return true;

  // Directory names sometimes include extra middle names or initials.
  const leftParts = first.split(" ");
  const rightParts = second.split(" ");
  return leftParts.length >= 2 && rightParts.length >= 2
    && leftParts[0] === rightParts[0]
    && leftParts[leftParts.length - 1] === rightParts[rightParts.length - 1];
}

function canUseFaculty(task, affectedSlots, state) {
  if (!task.faculty) return true;
  const facultyNames = splitFacultyNames(task.faculty);

  return affectedSlots.every((slot) => {
    return facultyNames.every((faculty) => {
      return getBookingKeys(faculty, slot.day, slot.time).every((key) => !state.facultyBookings.has(key));
    });
  });
}

// The individual labs a lab task covers, e.g. every batch's lab in a parallel block.
function getLabNames(task) {
  return (task.batches || []).map((batch) => batch.subject).filter(Boolean).concat(task.subjectName);
}

function hasSameLabOnDay(task, day, state) {
  const names = new Set(getLabNames(task));
  return [...state.assignments.entries()].some(([key, assignment]) => {
    return key.startsWith(`${day}__`)
      && normalizeType(assignment.type, assignment.subject) === "LAB"
      && getLabNames({ batches: assignment.batches, subjectName: assignment.subject }).some((name) => names.has(name));
  });
}

function canPlaceLab(task, startSlot, state, classSlotsByDay) {
  const daySlots = classSlotsByDay[startSlot.day];
  const dayState = state.dayState[startSlot.day];
  const startIndex = daySlots.findIndex((slot) => slot.time === startSlot.time);
  const duration = task.labSlots || 2;
  const validStarts = getLabStartOptions(duration, state);

  if (!validStarts || !validStarts.has(startSlot.time)) return null;
  // Saturday is reserved for lighter theory sessions, even when it is active.
  if (startSlot.day === "SAT") return null;
  if (task.closesDay && !["14:00-15:00", "15:00-16:00"].includes(startSlot.time)) return null;
  if (
    dayState.closingSubjectKey &&
    dayState.closingSubjectKey !== task.subjectKey &&
    !(dayState.closingIsMajorMinor && task.isMajorMinor)
  ) return null;
  const trackingKey = getTrackingKey(task);
  if (state.options.singleLabSessionPerWeek && task.enforceSingleWeekly && state.weeklyLabSubjects.has(trackingKey)) return null;
  if (getSubjectCountForDay(state, trackingKey, startSlot.day) > 0) return null;
  if (dayState.labCount >= (state.options.maxLabsPerDay || 1)) return null;
  // Spread each lab's sessions across different days.
  if (!task.isRotation && hasSameLabOnDay(task, startSlot.day, state)) return null;
  const affectedSlots = daySlots.slice(startIndex, startIndex + duration);

  if (affectedSlots.length !== duration) return null;
  if (affectedSlots.some((slot, index) => slot.classIndex !== affectedSlots[0].classIndex + index)) return null;
  if (affectedSlots.some((slot) => state.assignments.has(`${slot.day}__${slot.time}`))) return null;

  const laterAssignments = [...state.assignments.entries()].filter(([key]) => {
    const [day, time] = key.split("__");
    if (day !== startSlot.day) return false;
    const period = PERIODS.find((item) => item.time === time);
    return period && period.classIndex > affectedSlots[affectedSlots.length - 1].classIndex;
  });

  if (!state.options.allowClassesAfterLab) {
    if (startSlot.time === "10:00-11:00" && laterAssignments.length) return null;
    if (startSlot.time === "11:15-12:15" && laterAssignments.length) return null;
    if (startSlot.time === "15:00-16:00" && laterAssignments.length) return null;
    if (duration === 3 && laterAssignments.length) return null;
  }

  if (!state.options.allowClassesAfterLab && (startSlot.time === "13:00-14:00" || startSlot.time === "14:00-15:00")) {
    const laterNonClosingAssignment = laterAssignments.some(([, assignment]) => {
      return !String(assignment.subject || "").toLowerCase().includes("major")
        && !String(assignment.subject || "").toLowerCase().includes("minor");
    });

    if (laterNonClosingAssignment) return null;
    if (laterAssignments.length > 1) return null;
  }

  if (!canUseFaculty(task, affectedSlots, state)) return null;

  return affectedSlots;
}

function isClosingMajorMinorAllowedAfterLab(dayState, task, slot) {
  return dayState.allowClosingMajorMinorAfterLab
    && task.isMajorMinor
    && !task.isLab
    && slot.classIndex === dayState.labEndIndex + 1;
}

function canPlaceSingle(task, slot, state) {
  const dayState = state.dayState[slot.day];
  if (slot.day === "SAT" && !state.options.includeSaturday) return false;
  if (slot.day === "SAT" && (task.isMajorMinor || task.closesDay)) return false;
  if (task.saturdayOnly && slot.day !== "SAT") return false;
  if (state.assignments.has(`${slot.day}__${slot.time}`)) return false;

  if (!state.options.allowClassesAfterLab && dayState.hasLab && dayState.labEndIndex !== null && slot.classIndex > dayState.labEndIndex) {
    const canFollowLab = isClosingMajorMinorAllowedAfterLab(dayState, task, slot);

    if (!canFollowLab) return false;
  }

  if (task.isMajorMinor && !task.isLab) {
    const canBeAtStart = slot.classIndex <= 1;
    const canBeAtEnd = slot.classIndex >= 4;

    if (!canBeAtStart && !canBeAtEnd) return false;

    if (canBeAtStart) {
      const hasEarlierTeaching = [...dayState.usedClassIndices].some((classIndex) => classIndex < slot.classIndex);
      if (hasEarlierTeaching) return false;
    }
  }

  if (task.closesDay) {
    const isEndPlacement = slot.classIndex >= 4;
    if (!task.isMajorMinor || isEndPlacement) {
      if (slot.classIndex < 4) return false;
      if (
        dayState.closingSubjectKey &&
        dayState.closingSubjectKey !== task.subjectKey &&
        !(dayState.closingIsMajorMinor && task.isMajorMinor)
      ) return false;

      if (dayState.hasLab && slot.classIndex > dayState.labEndIndex) {
        const canFollowLab = isClosingMajorMinorAllowedAfterLab(dayState, task, slot);
        if (!canFollowLab) return false;
      }

      const laterFilledWithOtherSubject = [...state.assignments.entries()].some(([key, assignment]) => {
        const [day, time] = key.split("__");
        if (day !== slot.day) return false;
        const period = PERIODS.find((item) => item.time === time);
        return period && period.classIndex > slot.classIndex && assignment.subject !== task.subjectName;
      });

      if (laterFilledWithOtherSubject) return false;
    }
  } else if (
    dayState.closingSubjectKey &&
    dayState.closingStartIndex !== null &&
    slot.classIndex >= dayState.closingStartIndex
  ) {
    return false;
  }

  return canUseFaculty(task, [slot], state);
}

function getDayCapacity(day) {
  return day === "SAT" ? 7 : 7;
}

function isFourthYearClassSlots(classSlotsByDay) {
  return classSlotsByDay.MON?.some((slot) => slot.time === "11:00-12:00");
}

function placeTask(task, affectedSlots, state) {
  const day = affectedSlots[0].day;
  const dayState = state.dayState[day];

  for (const slot of affectedSlots) {
    state.assignments.set(`${slot.day}__${slot.time}`, {
      subject: task.subjectName,
      faculty: task.faculty,
      type: task.type,
      batches: task.batches
    });
    dayState.usedClassIndices.add(slot.classIndex);

    for (const faculty of splitFacultyNames(task.faculty)) {
      getBookingKeys(faculty, slot.day, slot.time).forEach((key) => state.facultyBookings.add(key));
    }
  }

  dayState.teachingCount += affectedSlots.length;
  incrementSubjectCount(state, getTrackingKey(task), day, affectedSlots.length);

  if (!task.isLab && affectedSlots.length === 1 && affectedSlots[0].classIndex === 0) {
    state.firstSlotCounts.set(
      task.subjectKey,
      (state.firstSlotCounts.get(task.subjectKey) || 0) + 1
    );
  }

  if (task.isLab) {
    dayState.hasLab = true;
    dayState.labCount += 1;
    dayState.labStartIndex = dayState.labStartIndex === null
      ? affectedSlots[0].classIndex
      : Math.min(dayState.labStartIndex, affectedSlots[0].classIndex);
    dayState.labEndIndex = dayState.labEndIndex === null
      ? affectedSlots[affectedSlots.length - 1].classIndex
      : Math.max(dayState.labEndIndex, affectedSlots[affectedSlots.length - 1].classIndex);
    dayState.allowClosingMajorMinorAfterLab =
      !task.isMajorMinor && affectedSlots[0].classIndex === 4;
    if (state.options.singleLabSessionPerWeek && task.enforceSingleWeekly) {
      state.weeklyLabSubjects.add(getTrackingKey(task));
    }
  }

  if (task.closesDay && affectedSlots[0].classIndex >= 4) {
    dayState.closingSubjectKey = task.subjectKey;
    dayState.closingIsMajorMinor = task.isMajorMinor;
    dayState.closingStartIndex =
      dayState.closingStartIndex === null
        ? affectedSlots[0].classIndex
        : Math.min(dayState.closingStartIndex, affectedSlots[0].classIndex);
  }
}

function unplaceTask(task, affectedSlots, state) {
  const day = affectedSlots[0].day;
  const dayState = state.dayState[day];

  for (const slot of affectedSlots) {
    state.assignments.delete(`${slot.day}__${slot.time}`);
    dayState.usedClassIndices.delete(slot.classIndex);

    for (const faculty of splitFacultyNames(task.faculty)) {
      getBookingKeys(faculty, slot.day, slot.time).forEach((key) => state.facultyBookings.delete(key));
    }
  }

  dayState.teachingCount -= affectedSlots.length;
  incrementSubjectCount(state, getTrackingKey(task), day, -affectedSlots.length);

  if (!task.isLab && affectedSlots.length === 1 && affectedSlots[0].classIndex === 0) {
    const nextCount = (state.firstSlotCounts.get(task.subjectKey) || 0) - 1;
    if (nextCount <= 0) {
      state.firstSlotCounts.delete(task.subjectKey);
    } else {
      state.firstSlotCounts.set(task.subjectKey, nextCount);
    }
  }

  if (task.isLab) {
    dayState.labCount = Math.max(0, dayState.labCount - 1);
    dayState.hasLab = dayState.labCount > 0;
    if (!dayState.hasLab) {
      dayState.labStartIndex = null;
      dayState.labEndIndex = null;
    } else {
      const remainingLabIndices = [...state.assignments.entries()]
        .filter(([key, assignment]) => {
          const [assignedDay] = key.split("__");
          return assignedDay === day && normalizeType(assignment.type, assignment.subject) === "LAB";
        })
        .map(([key]) => {
          const [, time] = key.split("__");
          return PERIODS.find((period) => period.time === time)?.classIndex;
        })
        .filter((classIndex) => classIndex !== undefined && classIndex !== null);

      dayState.labStartIndex = Math.min(...remainingLabIndices);
      dayState.labEndIndex = Math.max(...remainingLabIndices);
    }
    dayState.allowClosingMajorMinorAfterLab = false;
    if (state.options.singleLabSessionPerWeek && task.enforceSingleWeekly) {
      state.weeklyLabSubjects.delete(getTrackingKey(task));
    }
  }

  if (task.closesDay) {
    const remainingClosingAssignments = [...state.assignments.entries()]
      .filter(([key, assignment]) => {
        const [assignedDay] = key.split("__");
        return assignedDay === day && assignment.subject === task.subjectName;
      })
      .map(([key]) => {
        const [, time] = key.split("__");
        return PERIODS.find((period) => period.time === time)?.classIndex;
      })
      .filter((classIndex) => classIndex !== undefined && classIndex !== null);

    if (!remainingClosingAssignments.length) {
      dayState.closingSubjectKey = null;
      dayState.closingIsMajorMinor = false;
      dayState.closingStartIndex = null;
    } else {
      dayState.closingIsMajorMinor = task.isMajorMinor;
      dayState.closingStartIndex = Math.min(...remainingClosingAssignments);
    }
  }
}

function getLabScore(task, day, affectedSlots, state) {
  const dayState = state.dayState[day];
  const loadRatio = dayState.teachingCount / getDayCapacity(day);
  let score = 0;

  score += affectedSlots[0].time === "14:00-15:00" ? 18 : 12;
  score += dayState.teachingCount > 0 ? 6 : 0;
  score += task.isMajorMinor || task.closesDay ? 14 : 0;
  score -= affectedSlots[0].classIndex >= 4 && dayState.teachingCount === 0 ? 8 : 0;
  score -= loadRatio * 20;

  return score;
}

function placeLabs(tasks, state, classSlotsByDay, taskIndex = 0, afterLabs = null) {
  if (isSearchTimedOut()) return false;

  if (taskIndex >= tasks.length) {
    return afterLabs ? afterLabs() : true;
  }

  const task = tasks[taskIndex];
  const candidates = [];

  for (const day of DAYS) {
    for (const slot of classSlotsByDay[day]) {
      const affectedSlots = canPlaceLab(task, slot, state, classSlotsByDay);
      if (!affectedSlots) continue;
      candidates.push({
        affectedSlots,
        score: getLabScore(task, day, affectedSlots, state)
      });
    }
  }

  candidates.sort((left, right) => right.score - left.score);

  for (const candidate of candidates) {
    placeTask(task, candidate.affectedSlots, state);
    if (placeLabs(tasks, state, classSlotsByDay, taskIndex + 1, afterLabs)) {
      return true;
    }
    unplaceTask(task, candidate.affectedSlots, state);
  }

  return false;
}

function getSingleScore(task, slot, state, classSlotsByDay) {
  const dayState = state.dayState[slot.day];
  const currentIndices = [...dayState.usedClassIndices];
  const nextIndices = [...currentIndices, slot.classIndex];
  const sameSubjectCount = getSubjectCountForDay(state, task.subjectKey, slot.day);
  const touchesExistingClass = currentIndices.includes(slot.classIndex - 1) || currentIndices.includes(slot.classIndex + 1);
  const loadRatio = dayState.teachingCount / getDayCapacity(slot.day);
  const firstSlotCount = state.firstSlotCounts.get(task.subjectKey) || 0;
  const isFourthYear = isFourthYearClassSlots(classSlotsByDay);
  const earlierEmptySlots = classSlotsByDay[slot.day].filter((classSlot) => {
    return classSlot.classIndex < slot.classIndex
      && !state.assignments.has(`${classSlot.day}__${classSlot.time}`);
  }).length;
  let score = 0;

  score -= countGaps(nextIndices) * 12;
  score -= slot.classIndex * (task.isMajorMinor || task.closesDay ? -6 : 3);
  score += currentIndices.length > 0 && touchesExistingClass ? 8 : 0;
  score += currentIndices.length === 0 && slot.classIndex <= 1 ? 5 : 0;
  score -= currentIndices.length === 0 && slot.classIndex >= 4 ? 8 : 0;
  score += sameSubjectCount === 0 ? 3 : -5;
  score -= loadRatio * 18;
  score -= dayState.teachingCount * 0.5;
  score += task.closesDay ? slot.classIndex * 10 : 0;
  score -= slot.classIndex === 0 ? firstSlotCount * 14 : 0;
  // Saturday is a full working day, but it carries the lighter subjects and stays short.
  if (slot.day === "SAT") {
    score += task.isLight ? 25 : -30;
    score -= slot.classIndex * 4;
  }

  if (isFourthYear && !task.isMajorMinor && !task.closesDay) {
    score += (6 - slot.classIndex) * 7;
    score -= earlierEmptySlots * 16;
    score += slot.classIndex <= 2 ? 12 : -8;
    score -= sameSubjectCount * 100;

    if (dayState.hasLab && dayState.labStartIndex !== null && slot.classIndex < dayState.labStartIndex) {
      score += 70;
      score -= earlierEmptySlots * 24;
    }
  }

  return score;
}

function getProjectScore(task, slot, state) {
  const dayState = state.dayState[slot.day];
  const currentIndices = [...dayState.usedClassIndices];
  const nextIndices = [...currentIndices, slot.classIndex];
  const touchesExistingClass = currentIndices.includes(slot.classIndex - 1) || currentIndices.includes(slot.classIndex + 1);
  const loadRatio = dayState.teachingCount / getDayCapacity(slot.day);
  let score = 0;

  score -= countGaps(nextIndices) * 10;
  score += slot.classIndex * 8;
  score += currentIndices.length > 0 && touchesExistingClass ? 10 : 0;
  score += dayState.teachingCount > 0 ? 4 : -12;
  score -= loadRatio * 12;

  return score;
}

function fillSingles(tasks, state, classSlotsByDay) {
  const orderedTasks = [...tasks].sort((left, right) => {
    if (left.closesDay !== right.closesDay) {
      return Number(right.closesDay) - Number(left.closesDay);
    }
    if (left.isMajorMinor !== right.isMajorMinor) {
      return Number(right.isMajorMinor) - Number(left.isMajorMinor);
    }
    return left.subjectName.localeCompare(right.subjectName);
  });
  const placed = [];

  for (const task of orderedTasks) {
    if (isSearchTimedOut()) return false;

    const candidates = [];

    for (const day of DAYS) {
      for (const slot of classSlotsByDay[day]) {
        if (!canPlaceSingle(task, slot, state)) continue;

        candidates.push({
          slot,
          score: getSingleScore(task, slot, state, classSlotsByDay)
        });
      }
    }

    candidates.sort((left, right) => right.score - left.score);

    if (!candidates.length) {
      if (process.env.DEBUG_SCHEDULER === "1") {
        console.log("NO_SINGLE_CANDIDATE", task.subjectName, task.type, task.isMajorMinor, task.closesDay);
        console.log([...state.assignments.entries()].map(([key, value]) => `${key}:${value.subject}`).join("\n"));
      }
      for (let index = placed.length - 1; index >= 0; index -= 1) {
        unplaceTask(placed[index].task, placed[index].slots, state);
      }
      return false;
    }

    const slots = [candidates[0].slot];
    placeTask(task, slots, state);
    placed.push({ task, slots });
  }

  return true;
}

function fillProjects(tasks, state, classSlotsByDay) {
  const orderedTasks = [...tasks];
  const placed = [];

  for (const task of orderedTasks) {
    if (isSearchTimedOut()) return false;

    const candidates = [];

    for (const day of DAYS) {
      for (const slot of classSlotsByDay[day]) {
        if (!canPlaceSingle(task, slot, state)) continue;

        candidates.push({
          slot,
          score: getProjectScore(task, slot, state)
        });
      }
    }

    candidates.sort((left, right) => right.score - left.score);

    if (!candidates.length) {
      for (let index = placed.length - 1; index >= 0; index -= 1) {
        unplaceTask(placed[index].task, placed[index].slots, state);
      }
      return false;
    }

    const slots = [candidates[0].slot];
    placeTask(task, slots, state);
    placed.push({ task, slots });
  }

  return true;
}

function canPlaceProjectModeTheory(task, slot, state) {
  if (slot.day === "SAT" && !state.options.includeSaturday) return false;
  if (slot.classIndex > 2) return false;
  if (state.assignments.has(`${slot.day}__${slot.time}`)) return false;
  if (getSubjectCountForDay(state, task.subjectKey, slot.day) > 0) return false;

  return canUseFaculty(task, [slot], state);
}

function getProjectModeTheoryScore(task, slot, state) {
  const dayState = state.dayState[slot.day];
  const firstSlotCount = state.firstSlotCounts.get(task.subjectKey) || 0;
  let score = 0;

  score += slot.classIndex === 0 ? 18 : 0;
  score += slot.classIndex === 1 ? 12 : 0;
  score += slot.classIndex === 2 ? 6 : 0;
  score -= dayState.teachingCount * 4;
  score -= firstSlotCount * 8;

  return score;
}

function fillProjectModeTheory(tasks, state, classSlotsByDay) {
  const orderedTasks = [...tasks].sort((left, right) => {
    if (left.isMajorMinor !== right.isMajorMinor) {
      return Number(left.isMajorMinor) - Number(right.isMajorMinor);
    }
    return left.subjectName.localeCompare(right.subjectName);
  });

  for (const task of orderedTasks) {
    if (isSearchTimedOut()) return false;

    const candidates = [];

    for (const day of DAYS) {
      for (const slot of classSlotsByDay[day]) {
        if (!canPlaceProjectModeTheory(task, slot, state)) continue;

        candidates.push({
          slot,
          score: getProjectModeTheoryScore(task, slot, state)
        });
      }
    }

    candidates.sort((left, right) => right.score - left.score);

    if (!candidates.length) {
      return false;
    }

    placeTask(task, [candidates[0].slot], state);
  }

  return true;
}

function canPlaceProjectBlock(task, slot, state) {
  if (slot.day === "SAT") return false;
  if (state.assignments.has(`${slot.day}__${slot.time}`)) return false;
  return canUseFaculty(task, [slot], state);
}

function getProjectBlockScore(slot, state) {
  const dayState = state.dayState[slot.day];
  const currentIndices = [...dayState.usedClassIndices];
  const nextIndices = [...currentIndices, slot.classIndex];
  const touchesExistingClass = currentIndices.includes(slot.classIndex - 1) || currentIndices.includes(slot.classIndex + 1);
  let score = 0;

  score += slot.classIndex >= 3 ? 20 : 0;
  score += slot.classIndex >= 4 ? 10 : 0;
  score += touchesExistingClass ? 8 : 0;
  score -= countGaps(nextIndices) * 14;
  score -= dayState.teachingCount * 1.5;
  if (slot.day === "SAT") score -= 40 + slot.classIndex * 15;

  return score;
}

function fillProjectModeProjects(tasks, state, classSlotsByDay) {
  const placed = [];

  for (const task of tasks) {
    if (isSearchTimedOut()) return false;

    const candidates = [];

    for (const day of DAYS) {
      for (const slot of classSlotsByDay[day]) {
        if (!canPlaceProjectBlock(task, slot, state)) continue;

        candidates.push({
          slot,
          score: getProjectBlockScore(slot, state)
        });
      }
    }

    candidates.sort((left, right) => right.score - left.score);

    if (!candidates.length) {
      for (let index = placed.length - 1; index >= 0; index -= 1) {
        unplaceTask(placed[index].task, placed[index].slots, state);
      }
      return false;
    }

    const slots = [candidates[0].slot];
    placeTask(task, slots, state);
    placed.push({ task, slots });
  }

  return true;
}

function generateProjectModeTimetable(tasks, slots, options) {
  const projectSlots = slots;
  const classSlotsByDay = buildClassSlotsByDay(projectSlots);
  const state = createState(options);

  const theoryPlaced = fillProjectModeTheory(tasks.singles, state, classSlotsByDay);
  if (!theoryPlaced) return null;

  const projectsPlaced = fillProjectModeProjects(tasks.projects, state, classSlotsByDay);
  if (!projectsPlaced) return null;

  return mergeAssignmentsIntoSlots(projectSlots, state);
}

function mergeAssignmentsIntoSlots(slots, state) {
  return slots.map((slot) => {
    const assignment = state.assignments.get(`${slot.day}__${slot.time}`);

    if (!assignment) {
      return slot;
    }

    return {
      ...slot,
      type: assignment.type,
      subject: assignment.subject,
      faculty: assignment.faculty,
      batches: assignment.batches || null
    };
  });
}

function splitLabHours(totalHours) {
  const hours = Number(totalHours) || 0;
  const segments = [];
  let remaining = hours;

  if (hours > 0 && hours % 2 === 0 && hours % 3 !== 0) {
    return Array.from({ length: hours / 2 }, () => 2);
  }

  while (remaining > 0) {
    if (remaining === 1) {
      return null;
    }

    if (remaining === 2 || remaining === 3) {
      segments.push(remaining);
      remaining = 0;
      continue;
    }

    if (remaining === 4) {
      segments.push(2, 2);
      remaining = 0;
      continue;
    }

    segments.push(3);
    remaining -= 3;
  }

  return segments;
}

function buildTasks(subjects) {
  const labs = [];
  const singles = [];
  const projects = [];

  for (const subject of subjects) {
    if (subject.isProject) {
      for (let index = 0; index < subject.hoursPerWeek; index += 1) {
        projects.push({
          subjectKey: subject.key,
          subjectName: subject.name,
          faculty: subject.faculty,
          batches: subject.batches,
          type: subject.type,
          isLab: false,
          isProject: true,
          isMajorMinor: false,
          closesDay: false,
          saturdayOnly: subject.saturdayOnly
        });
      }
      continue;
    }

    if (subject.isLab) {
      const segments = subject.segmentBatches && subject.labBlockHours
        ? subject.segmentBatches.map(() => subject.labBlockHours)
        : splitLabHours(subject.hoursPerWeek);
      if (!segments) {
        return null;
      }

      segments.forEach((segment, segmentIndex) => {
        labs.push({
          subjectKey: `${subject.key}::LAB_SEGMENT_${segmentIndex}`,
          repeatGroupKey: subject.key,
          subjectName: subject.name,
          faculty: subject.faculty,
          // Rotating lab groups give each block its own batch-to-lab mapping.
          batches: subject.segmentBatches?.[segmentIndex] || subject.batches,
          isRotation: Boolean(subject.segmentBatches),
          type: subject.type,
          isLab: true,
          labSlots: segment,
          isMajorMinor: subject.isMajorMinor,
          closesDay: subject.closesDay,
          enforceSingleWeekly: segments.length === 1
        });
      });
      continue;
    }

    for (let index = 0; index < subject.hoursPerWeek; index += 1) {
      singles.push({
        subjectKey: subject.key,
        subjectName: subject.name,
        faculty: subject.faculty,
        batches: subject.batches,
        type: subject.type,
        isLab: false,
        isProject: false,
        isMajorMinor: subject.isMajorMinor,
        closesDay: subject.closesDay,
        saturdayOnly: subject.saturdayOnly,
        isLight: subject.isLight
      });
    }
  }

  return { labs, singles, projects };
}

function generateTimetable(subjects, slots, options = {}) {
  setSearchDeadline(options.timeoutMs || 12000);

  const normalizedSubjects = normalizeSubjects(subjects);
  const tasks = buildTasks(normalizedSubjects);

  if (!tasks) {
    return null;
  }

  const classSlotsByDay = buildClassSlotsByDay(slots);
  const state = createState(options);

  if (tasks.projects.length && !tasks.labs.length) {
    return generateProjectModeTimetable(tasks, slots, options);
  }

  const labsPlaced = placeLabs(tasks.labs, state, classSlotsByDay, 0, () => {
    return fillSingles(tasks.singles, state, classSlotsByDay)
      && fillProjects(tasks.projects, state, classSlotsByDay);
  });

  if (!labsPlaced) {
    return null;
  }

  return mergeAssignmentsIntoSlots(slots, state);
}

module.exports = {
  generateEmptySlots,
  generateFirstYearSlots,
  generateTimetable,
  normalizeType,
  normalizeFacultyName,
  facultyNamesMatch,
  splitLabHours,
  timeRangesOverlap,
  getBookingKeys,
  splitFacultyNames,
  PERIODS,
  FIRST_YEAR_PERIODS
};
