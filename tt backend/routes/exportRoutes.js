const express = require('express');
const { exportTimetableController } = require('../controllers/exportController');
const { requireRole } = require('../middlewares/auth');

const router = express.Router();

router.get('/export-timetable', requireRole('admin'), exportTimetableController);

module.exports = router;