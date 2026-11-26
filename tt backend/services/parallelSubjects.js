const { normalizeType, splitLabHours, facultyNamesMatch } = require("./slotEngine");

function key(value) {
  return String(value || "").toUpperCase().replace(/[^A-Z0-9]+/g, " ").trim();
}

const ECS_SEM5_PARALLEL_PAIRS = [
  ["Image Processing and Computer Vision", "Design and Analysis of Algorithms"],
  ["Robot Programming", "Embedded Systems for IOT"],
  ["Robot Programming Lab", "Embedded Systems for IOT Lab"]
];

const BATCH_LETTERS = "ABCDEFGHIJ";
const ELECTIVE_BATCH_COUNT = 3;
const GROUPED_ELECTIVE_PATTERN = /\b(open|professional|prof\.?)\s*elective|\b(OE|PE|OEC|PEC)\s*[-–]?\s*(\d+|I{1,3}|IV|V)?\s*[:\-–(]|\b(OE|PE|OEC|PEC)\s*[-–]?\s*(\d+|I{1,3}|IV|V)$/i;

function isPlaceholderFaculty(name) {
  return /^(none|-|tba|faculty tba|elective faculty|open elective faculty|honou?rs? faculty|major\/minor faculty|project guide|unassigned.*|not assigned.*)$/i
    .test(String(name || "").trim());
}

function unique(values) {
  return [...new Set(values.filter(Boolean))];
}

// Splits "A / B" or "(A/B) / C" into faculty groups, keeping bracketed names together.
function splitFacultyGroups(faculty) {
  const groups = [];
  let depth = 0;
  let current = "";

  for (const char of String(faculty || "")) {
    if (char === "(") depth += 1;
    if (char === ")") depth = Math.max(0, depth - 1);
    if (depth === 0 && /[/,;&]/.test(char)) {
      groups.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  groups.push(current);

  return groups
    .map((group) => group.trim().replace(/^\((.*)\)$/, "$1").trim())
    .filter((group) => group && !isPlaceholderFaculty(group));
}

function flattenFacultyNames(faculty) {
  return splitFacultyGroups(String(faculty || "").replace(/[()]/g, " "));
}

// Finds one subject name per batch, e.g. "Lab -III (ML/HDL/WSN)" or "Robot Programming Lab / Embedded Systems Lab".
function splitSubjectOptions(name, count) {
  const value = String(name || "").trim();
  const bracketed = value.match(/\(([^()]*\/[^()]*)\)/);
  const options = (bracketed ? bracketed[1].split("/") : value.split(/\s+\/\s*|\s*\/\s+/))
    .map((option) => option.trim())
    .filter(Boolean);

  if (options.length !== count) return null;
  // Avoid splitting names like "Engineering Graphics with UI / UX".
  if (!bracketed && options.some((option) => option.split(/\s+/).length < 2)) return null;
  return options;
}

function isLabSubject(subject) {
  return normalizeType(subject.type, subject.name) === "LAB";
}

function isGroupedElective(subject) {
  return !isLabSubject(subject) && GROUPED_ELECTIVE_PATTERN.test(String(subject.name || ""));
}

// A lab runs as one block, with each listed faculty member taking one batch.
function assignLabBatches(subject) {
  const facultyGroups = splitFacultyGroups(subject.faculty);
  if (facultyGroups.length < 2) return subject;

  const subjectOptions = splitSubjectOptions(subject.name, facultyGroups.length);
  return {
    ...subject,
    batches: facultyGroups.map((faculty, index) => ({
      batch: BATCH_LETTERS[index],
      subject: subjectOptions ? subjectOptions[index] : subject.name,
      faculty: flattenFacultyNames(faculty).join(" / ")
    }))
  };
}

function getElectiveOptions(electives) {
  if (electives.length > 1) {
    return electives.map((subject) => ({
      subject: String(subject.name).trim(),
      faculty: flattenFacultyNames(subject.faculty)
    }));
  }

  // A single elective row lists one faculty group per elective on offer.
  const [subject] = electives;
  const facultyGroups = splitFacultyGroups(subject.faculty);
  const subjectOptions = splitSubjectOptions(subject.name, facultyGroups.length);
  return facultyGroups.map((faculty, index) => ({
    subject: subjectOptions ? subjectOptions[index] : String(subject.name).trim(),
    faculty: flattenFacultyNames(faculty)
  }));
}

// Open and professional electives share one parallel slot group, with students split across three batches.
function groupElectives(subjects, warnings = []) {
  const electives = subjects.filter(isGroupedElective);
  if (!electives.length) return subjects;

  const electiveNames = electives.map((subject) => String(subject.name).trim()).join(", ");
  const options = getElectiveOptions(electives);
  if (options.length < 2) {
    warnings.push(`Electives (${electiveNames}): the sheet does not list separate elective options or faculty for three batches, so they were scheduled for the whole class. Add the three OE/PE options with their faculty.`);
    return subjects;
  }
  if (options.length !== ELECTIVE_BATCH_COUNT) {
    warnings.push(`Electives (${electiveNames}): found ${options.length} elective options, expected ${ELECTIVE_BATCH_COUNT} (one per batch).`);
  }
  const electiveHours = unique(electives.map((subject) => String(Number(subject.hoursPerWeek) || 0)));
  if (electiveHours.length > 1) {
    warnings.push(`Electives (${electiveNames}) have different weekly hours (${electiveHours.join(", ")}); they share the same slots, so ${Math.max(...electiveHours.map(Number))} hours were scheduled for all batches.`);
  }
  options.filter((option) => !option.faculty.length).forEach((option) => {
    warnings.push(`Elective "${option.subject}" has no faculty in the sheet.`);
  });

  const batchCount = Math.min(ELECTIVE_BATCH_COUNT, options.length);
  const batchOptions = Array.from({ length: batchCount }, () => []);
  options.forEach((option, index) => batchOptions[index % batchCount].push(option));

  const batches = batchOptions.map((batchOption, index) => ({
    batch: BATCH_LETTERS[index],
    subject: unique(batchOption.map((option) => option.subject)).join(" / "),
    faculty: unique(batchOption.flatMap((option) => option.faculty)).join(" / ")
  }));
  const allFaculty = unique(options.flatMap((option) => option.faculty)).join(" / ");
  const group = {
    ...electives[0],
    name: electives.length > 1
      ? `Elective Group (${unique(electives.map((subject) => String(subject.name).trim())).join(" / ")})`
      : electives[0].name,
    hoursPerWeek: Math.max(...electives.map((subject) => Number(subject.hoursPerWeek) || 0)),
    type: "THEORY",
    faculty: allFaculty || electives[0].faculty,
    batches
  };

  const firstIndex = subjects.indexOf(electives[0]);
  const remaining = subjects.filter((subject) => !electives.includes(subject));
  remaining.splice(firstIndex, 0, group);
  return remaining;
}

const LAB_ROTATION_BATCH_COUNT = 3;
const MAX_ROTATION_GROUPINGS = 40;

function sharesFaculty(left, right) {
  return flattenFacultyNames(left.faculty)
    .some((name) => flattenFacultyNames(right.faculty).some((other) => facultyNamesMatch(name, other)));
}

// Every way to split the lab sessions into side-by-side groups of up to three distinct
// labs with no shared teacher, shortest total class time first.
function listRotationGroupings(rotating, { sameDuration = false } = {}) {
  const sessions = rotating.flatMap((lab, labIndex) => {
    return lab.sessions.map((duration) => ({ labIndex, subject: lab.subject, duration }));
  });
  const groupings = [];

  const search = (remaining, groups) => {
    if (groupings.length >= 2000) return;
    if (!remaining.length) {
      groupings.push(groups);
      return;
    }

    const [first, ...rest] = remaining;
    // Fuller groups are tried first, so the earliest groupings found use the fewest blocks.
    const tryPartners = (startIndex, members) => {
      if (members.length < LAB_ROTATION_BATCH_COUNT) extendGroup(startIndex, members);
      search(rest.filter((session) => !members.includes(session)), [...groups, members]);
    };
    const extendGroup = (startIndex, members) => {
      const seen = new Set();
      for (let index = startIndex; index < rest.length; index += 1) {
        const session = rest[index];
        const signature = `${session.labIndex}:${session.duration}`;
        if (seen.has(signature)) continue;
        seen.add(signature);
        if (members.some((member) => member.labIndex === session.labIndex
          || sharesFaculty(member.subject, session.subject)
          || (sameDuration && member.duration !== session.duration))) continue;
        tryPartners(index + 1, [...members, session]);
      }
    };

    tryPartners(0, [first]);
  };

  search(sessions, []);

  const blocksPerGroup = sameDuration ? 1 : LAB_ROTATION_BATCH_COUNT;
  const classTime = (groups) => groups.reduce((sum, members) => {
    return sum + Math.max(...members.map((member) => member.duration)) * blocksPerGroup;
  }, 0);
  return groupings
    .sort((left, right) => classTime(left) - classTime(right) || left.length - right.length)
    .slice(0, MAX_ROTATION_GROUPINGS);
}

// Treats each lab's hours as the total across three batches and runs up to three
// different labs side by side, rotating batches between blocks. Labs whose hours
// do not split evenly across the batches stay as whole-class labs.
function rotateParallelLabs(subjects, variant = 0) {
  const rotating = [];
  const others = [];

  for (const subject of subjects) {
    const hours = Number(subject.hoursPerWeek) || 0;
    const sessions = hours % LAB_ROTATION_BATCH_COUNT === 0
      ? splitLabHours(hours / LAB_ROTATION_BATCH_COUNT)
      : null;

    if (isLabSubject(subject) && sessions) {
      rotating.push({ subject, sessions: [...sessions] });
    } else {
      others.push(subject);
    }
  }

  if (rotating.length < 2) return variant === 0 ? subjects : null;

  const groups = listRotationGroupings(rotating)[variant];
  if (!groups) return null;

  const rotationGroups = groups.map((members, groupIndex) => {
    const duration = Math.max(...members.map((member) => member.duration));
    const segmentBatches = Array.from({ length: LAB_ROTATION_BATCH_COUNT }, (_, block) => {
      return Array.from({ length: LAB_ROTATION_BATCH_COUNT }, (_, batchIndex) => {
        const member = members[(batchIndex + block) % LAB_ROTATION_BATCH_COUNT];
        return member && {
          batch: BATCH_LETTERS[batchIndex],
          subject: String(member.subject.name).trim(),
          faculty: flattenFacultyNames(member.subject.faculty).join(" / ")
        };
      }).filter(Boolean);
    });

    return {
      ...members[0].subject,
      name: `Lab Rotation ${groupIndex + 1} (${members.map((member) => String(member.subject.name).trim()).join(" / ")})`,
      hoursPerWeek: duration * LAB_ROTATION_BATCH_COUNT,
      type: "LAB",
      faculty: unique(members.flatMap((member) => flattenFacultyNames(member.subject.faculty))).join(" / ") || null,
      labBlockHours: duration,
      segmentBatches
    };
  });

  return [...others, ...rotationGroups];
}

function isMajorMinorLab(subject) {
  return Boolean(subject.is_major_minor) || /\b(major|minor|honou?rs?)\b/i.test(String(subject.name || ""));
}

// Lab hours listed per batch: up to three different labs with the same block length and
// different teachers run side by side, one per batch (A, B, C), in a single block.
// Labs that already name a teacher per batch keep their own batch split.
function groupParallelLabs(subjects, variant = 0, warnings = []) {
  const grouping = [];
  const others = [];

  for (const subject of subjects) {
    const sessions = isLabSubject(subject) && !subject.batches && !subject.segmentBatches && !isMajorMinorLab(subject)
      && splitFacultyGroups(subject.faculty).length < LAB_ROTATION_BATCH_COUNT
      ? splitLabHours(Number(subject.hoursPerWeek) || 0)
      : null;

    if (sessions) grouping.push({ subject, sessions: [...sessions] });
    else others.push(subject);
  }

  if (grouping.length < 2) return variant === 0 ? subjects : null;

  const groups = listRotationGroupings(grouping, { sameDuration: true })[variant];
  if (!groups) return null;

  const labGroups = groups.map((members, groupIndex) => {
    const names = members.map((member) => String(member.subject.name).trim());
    if (members.length === 1) {
      warnings.push(`${names[0]} (${members[0].duration} h block) has no other lab with the same block length and a free teacher to run beside it, so it runs for the whole class.`);
      return { ...members[0].subject, hoursPerWeek: members[0].duration };
    }
    if (members.length < LAB_ROTATION_BATCH_COUNT) {
      warnings.push(`Parallel lab block (${names.join(" / ")}) has only ${members.length} labs, so Batch ${BATCH_LETTERS[members.length]} has no lab in that block.`);
    }

    return {
      ...members[0].subject,
      name: `Parallel Labs ${groupIndex + 1} (${names.join(" / ")})`,
      hoursPerWeek: members[0].duration,
      type: "LAB",
      faculty: unique(members.flatMap((member) => flattenFacultyNames(member.subject.faculty))).join(" / ") || null,
      batches: members.map((member, index) => ({
        batch: BATCH_LETTERS[index],
        subject: names[index],
        faculty: flattenFacultyNames(member.subject.faculty).join(" / ")
      }))
    };
  });

  return [...others, ...labGroups];
}

function mergeEcsSemesterFivePairs(subjects) {
  const prepared = subjects;

  for (const [leftName, rightName] of ECS_SEM5_PARALLEL_PAIRS) {
    const leftIndex = prepared.findIndex((subject) => key(subject.name) === key(leftName));
    const rightIndex = prepared.findIndex((subject) => key(subject.name) === key(rightName));
    if (leftIndex < 0 || rightIndex < 0) continue;

    const left = prepared[leftIndex];
    const right = prepared[rightIndex];
    if (Number(left.hoursPerWeek) !== Number(right.hoursPerWeek)
      || key(left.type) !== key(right.type)) continue;

    prepared[leftIndex] = {
      ...left,
      name: `${left.name} / ${right.name}`,
      faculty: [left.faculty, right.faculty].filter(Boolean).join(" / ")
    };
    prepared.splice(rightIndex, 1);
  }

  return prepared;
}

function prepareSubjectsForTimetable(subjects, department, semester, options = {}) {
  const isEcsSemesterFive = department === "ECS" && Number(semester) === 5;
  const prepared = subjects.map((subject) => ({ ...subject }));
  const merged = isEcsSemesterFive ? mergeEcsSemesterFivePairs(prepared) : prepared;
  const warnings = options.warnings || [];
  const grouped = groupElectives(merged, warnings);
  // Lab hours that divide across three batches (and overload the week) rotate between batches;
  // every other lab runs in a single parallel block per session.
  const rotated = options.rotateLabs ? rotateParallelLabs(grouped, options.rotationVariant) : grouped;
  const withLabs = rotated && groupParallelLabs(rotated, options.parallelVariant || 0, warnings);
  if (!withLabs) return null;

  // Theory subjects stay as regular entries; only labs and electives are split into batches.
  return withLabs.map((subject) => ({
    ...(isLabSubject(subject) && !subject.segmentBatches && !subject.batches ? assignLabBatches(subject) : subject),
    saturdayOnly: isEcsSemesterFive && key(subject.name) === key("Entrepreneurship: Idea to Startup")
  }));
}

module.exports = { prepareSubjectsForTimetable };
