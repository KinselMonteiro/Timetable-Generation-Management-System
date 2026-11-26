const express = require("express");
const router = express.Router();
const upload = require("../middlewares/upload");
const { requireRole } = require("../middlewares/auth");

const adminOnly = requireRole("admin");
const staffOnly = requireRole("admin", "teacher");

const {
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
  getAttendanceSummaryController,
} = require("../controllers/academicController");

router.post(
  "/upload-subjects",
  adminOnly,
  upload.single("file"), // 🔥 THIS WAS MISSING OR WRONG
  uploadSubjectsController
);

router.get("/subjects", getSubjectsController);
router.delete("/subjects", adminOnly, deleteSubjectsController);
router.get("/load-sheets", getLoadSheetsController);
router.post("/preview-timetable", adminOnly, previewTimetableController);
router.post("/save-timetable", adminOnly, saveTimetableController);
router.post("/generate-timetable", adminOnly, generateTimetableController);
router.get("/timetable", getTimetableController);
router.get("/saved-timetables", getSavedTimetablesController);
router.delete("/saved-timetables", adminOnly, deleteSavedTimetableController);
router.get("/academic-years", getAcademicYearsController);
router.get("/teacher-timetable", getTeacherTimetableController);
router.post("/swap-slots", adminOnly, swapSlotsController);
router.get("/faculty-availability", getFacultyAvailabilityController);
router.post("/faculty-requests", staffOnly, createFacultyRequestController);
router.get("/faculty-requests", getFacultyRequestsController);
router.patch("/faculty-requests/:id/accept", staffOnly, acceptFacultyRequestController);
router.post("/upload-students", staffOnly, upload.single("file"), uploadStudentsController);
router.get("/students", getStudentsController);
router.get("/attendance", getAttendanceController);
router.post("/attendance", staffOnly, saveAttendanceController);
router.get("/attendance-summary", getAttendanceSummaryController);

module.exports = router;
