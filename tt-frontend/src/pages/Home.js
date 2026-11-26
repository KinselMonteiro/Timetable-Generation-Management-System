import React, { useCallback, useEffect, useState } from "react";
import API from "../services/api";
import "../styles/home.css";

const DEPARTMENT_LABELS = {
  COMP1: "COMP 1",
  COMP2: "COMP 2",
  ME_CIVIL: "M.E. Civil",
  ME_DATA_SCIENCE: "M.E. Data Science"
};

function Home({ user, setPage, academicYear }) {
  const [saved, setSaved] = useState([]);
  const [credentials, setCredentials] = useState([]);
  const [loadSheets, setLoadSheets] = useState([]);
  const [message, setMessage] = useState("");

  const loadLoadSheets = useCallback(() => {
    API.get("/load-sheets", { params: { academicYear } })
      .then((res) => setLoadSheets(res.data.loadSheets || []))
      .catch(() => setMessage("Could not load uploaded load sheets."));
  }, [academicYear]);

  const deleteLoadSheet = async (sheet) => {
    const label = DEPARTMENT_LABELS[sheet.department] || sheet.department;
    const confirmed = window.confirm(
      `Delete the load sheet (${sheet.subjectCount} subjects) for ${label}, Year ${sheet.year}, Semester ${sheet.semester} (${sheet.academicYear})? Saved timetables are not affected.`
    );
    if (!confirmed) return;

    try {
      const res = await API.delete("/subjects", {
        params: { academicYear: sheet.academicYear, department: sheet.department, year: sheet.year, semester: sheet.semester }
      });
      setMessage(`Deleted ${res.data.deleted} subjects for ${label}, Year ${sheet.year}, Semester ${sheet.semester}.`);
      loadLoadSheets();
    } catch (err) {
      setMessage(err.response?.data?.message || "Delete failed");
    }
  };

  const loadSaved = useCallback(() => {
    API.get("/saved-timetables", { params: { academicYear } })
      .then((res) => setSaved(res.data.timetables || []))
      .catch(() => setMessage("Could not load saved timetable summary."));
  }, [academicYear]);

  const deleteSavedTimetable = async (item) => {
    const label = DEPARTMENT_LABELS[item.department] || item.department;
    const confirmed = window.confirm(
      `Delete the saved timetable for ${label}, Year ${item.year}, Semester ${item.semester} (${item.academicYear})? The load sheet is not affected.`
    );
    if (!confirmed) return;

    try {
      await API.delete("/saved-timetables", {
        params: { academicYear: item.academicYear, department: item.department, year: item.year, semester: item.semester }
      });
      setMessage(`Deleted saved timetable for ${label}, Year ${item.year}, Semester ${item.semester}.`);
      loadSaved();
    } catch (err) {
      setMessage(err.response?.data?.message || "Delete failed");
    }
  };

  useEffect(() => {
    loadSaved();

    if (user?.role === "admin") {
      API.get("/auth/credentials")
        .then((res) => setCredentials(res.data.credentials || []))
        .catch(() => {});
      loadLoadSheets();
    }
  }, [user, loadSaved, loadLoadSheets]);

  return (
    <div className="home-container">
      <div className="dashboard-overview">
        <div>
          <p className="section-kicker">Overview</p>
          <h1 className="welcome-text">Welcome, {user?.name}</h1>
          <p className="section-copy">
            Manage load sheets, generate clash-aware schedules, review saved timetables, and export approved grids.
          </p>
        </div>
        <div className="overview-stats">
          <div>
            <strong>{saved.length}</strong>
            <span>Saved timetables ({academicYear})</span>
          </div>
          {user?.role === "admin" && (
            <div>
              <strong>{credentials.length || "-"}</strong>
              <span>User accounts</span>
            </div>
          )}
        </div>
      </div>

      {message && <p className="status-message">{message}</p>}

      <div className="dashboard-grid">
        <button className="dashboard-card" onClick={() => setPage("upload")}>
          <span>01</span>
          <strong>Upload Loadsheet</strong>
          <p>Add Excel subject loads department-wise.</p>
        </button>
        <button className="dashboard-card" onClick={() => setPage("generate")}>
          <span>02</span>
          <strong>Generate & Save</strong>
          <p>Preview the timetable, then save only when approved.</p>
        </button>
        <button className="dashboard-card" onClick={() => setPage("view")}>
          <span>03</span>
          <strong>View & Export</strong>
          <p>Review saved grids and export them to Excel.</p>
        </button>
      </div>

      <div className="page-section">
        <div className="section-heading">
          <p className="section-kicker">Saved Timetables</p>
          <h2>Saved Schedule Summary · {academicYear}</h2>
        </div>

        <div className="summary-list">
          {saved.length ? saved.map((item) => (
            <div className="summary-row" key={`${item.academicYear}-${item.department}-${item.year}-${item.semester}`}>
              <strong>{DEPARTMENT_LABELS[item.department] || item.department}</strong>
              <span>Year {item.year}, Semester {item.semester}</span>
              <span>{item.slotCount} saved slots</span>
              {user?.role === "admin" && (
                <button className="secondary-button" onClick={() => deleteSavedTimetable(item)}>
                  Delete
                </button>
              )}
            </div>
          )) : <p className="status-message">No saved timetables for {academicYear} yet.</p>}
        </div>
      </div>

      {user?.role === "admin" && (
        <div className="page-section">
          <div className="section-heading">
            <p className="section-kicker">Load Sheets</p>
            <h2>Uploaded Load Sheets · {academicYear}</h2>
            <p className="section-copy">
              Deleting a load sheet removes its subjects only; saved timetables are not affected.
            </p>
          </div>

          <div className="summary-list">
            {loadSheets.length ? loadSheets.map((sheet) => (
              <div className="summary-row" key={`${sheet.department}-${sheet.year}-${sheet.semester}`}>
                <strong>{DEPARTMENT_LABELS[sheet.department] || sheet.department}</strong>
                <span>Year {sheet.year}, Semester {sheet.semester}</span>
                <span>{sheet.subjectCount} subjects</span>
                <button className="secondary-button" onClick={() => deleteLoadSheet(sheet)}>
                  Delete
                </button>
              </div>
            )) : <p className="status-message">No load sheets uploaded for {academicYear} yet.</p>}
          </div>
        </div>
      )}

      {user?.role === "admin" && (
        <div className="page-section">
          <div className="section-heading">
            <p className="section-kicker">Access Control</p>
            <h2>User Accounts</h2>
            <p className="section-copy">
              Teacher accounts are created automatically from faculty names already present in the database. Login
              details are kept outside the dashboard for privacy.
            </p>
          </div>

          <div className="summary-list">
            <div className="summary-row">
              <strong>{credentials.length} accounts ready</strong>
              <span>{credentials.filter((account) => account.role === "admin").length} admin</span>
              <span>{credentials.filter((account) => account.role === "teacher").length} teachers</span>
              <span>{credentials.filter((account) => account.role === "student").length} students</span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default Home;
