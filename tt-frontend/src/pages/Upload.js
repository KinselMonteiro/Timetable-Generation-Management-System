import React, { useCallback, useEffect, useState } from "react";
import api from "../services/api";

function Upload({ academicYear, department, year, semester }) {
  const [file, setFile] = useState(null);
  const [message, setMessage] = useState("");
  const [subjectCount, setSubjectCount] = useState(null);

  const loadSubjectCount = useCallback(async () => {
    try {
      const res = await api.get("/subjects", { params: { academicYear, department, year, semester } });
      setSubjectCount(res.data.subjects?.length || 0);
    } catch (err) {
      setSubjectCount(null);
    }
  }, [academicYear, department, year, semester]);

  useEffect(() => {
    loadSubjectCount();
  }, [loadSubjectCount]);

  // A file picked for one academic year or class must not be uploaded into another.
  useEffect(() => {
    setFile(null);
    setMessage("");
  }, [academicYear, department, year, semester]);

  const deleteLoadSheet = async () => {
    const confirmed = window.confirm(
      `Delete the load sheet (${subjectCount} subjects) for ${department}, Year ${year}, Semester ${semester} (${academicYear})? Saved timetables are not affected.`
    );
    if (!confirmed) return;

    try {
      const res = await api.delete("/subjects", { params: { academicYear, department, year, semester } });
      setMessage(`Deleted ${res.data.deleted} subjects for ${department}, Year ${year}, Semester ${semester} (${academicYear})`);
      loadSubjectCount();
    } catch (err) {
      setMessage(err.response?.data?.message || "Delete failed");
    }
  };

  const handleFileChange = (e) => {
    setFile(e.target.files[0]);
  };

  const uploadFile = async () => {
    if (!file) {
      alert("Please select an Excel file");
      return;
    }

    try {
      const formData = new FormData();
      formData.append("file", file);
      formData.append("academicYear", academicYear);
      formData.append("department", department);
      formData.append("year", year);
      formData.append("semester", semester);

      const res = await api.post(
        "/upload-subjects",
        formData,
        {
          headers: {
            "Content-Type": "multipart/form-data"
          }
        }
      );

      setMessage(`Uploaded ${res.data.uploaded} subjects for ${department}, Year ${year}, Semester ${semester} (${academicYear})`);
      loadSubjectCount();
    } catch (err) {
      console.error("UPLOAD ERROR:", err);
      setMessage(err.response?.data?.message || "Upload failed");
    }
  };

  return (
    <div className="page-section">
      <div className="section-heading">
        <p className="section-kicker">Data Import</p>
        <h2>Upload Subjects</h2>
        <p className="section-copy">
          Selected target: {academicYear} · {department}, Year {year}, Semester {semester}. Upload the sheet that matches this department and semester.
        </p>
        {subjectCount !== null && (
          <p className="section-copy">
            {subjectCount ? `Current load sheet: ${subjectCount} subjects.` : `No load sheet uploaded for ${academicYear} for this selection yet.`}
          </p>
        )}
      </div>

      <div className="action-panel">
        <input
          key={`${academicYear}-${department}-${year}-${semester}`}
          className="file-input"
          type="file"
          accept=".xlsx,.xls"
          onChange={handleFileChange}
        />

        <button className="primary-button" onClick={uploadFile}>
          Upload Excel
        </button>

        <button className="secondary-button" onClick={deleteLoadSheet} disabled={!subjectCount}>
          Delete Load Sheet
        </button>
      </div>

      {message && <p className="status-message">{message}</p>}
    </div>
  );
}

export default Upload;
