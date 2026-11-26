const express = require("express");
const cors = require("cors");

const app = express();
const PORT = process.env.PORT || 5003;

// The export filename is read by the frontend when it downloads the file.
app.use(cors({ exposedHeaders: ["Content-Disposition"] }));
app.use(express.json());

const academicRoutes = require("./routes/academicRoutes");
const authRoutes = require("./routes/authRoutes");
const exportRoutes = require("./routes/exportRoutes");
const calendarRoutes = require("./routes/calendarRoutes");
const { requireAuth } = require("./middlewares/auth");

// Login is the only route open without a token.
app.use("/api/auth", authRoutes);
app.use("/api", requireAuth);
app.use("/api", academicRoutes);
app.use("/api", exportRoutes);
app.use("/api/calendar", calendarRoutes);

const { ensureAcademicYearColumn } = require("./services/academicYear");
const { ensureBatchesColumn } = require("./services/slotBatches");

ensureAcademicYearColumn()
  .catch((err) => console.error("Academic year migration failed:", err.message))
  .then(() => ensureBatchesColumn())
  .catch((err) => console.error("Batches migration failed:", err.message))
  .finally(() => {
    app.listen(PORT, () => {
      console.log(`SERVER RUNNING ON ${PORT}`);
    });
  });
