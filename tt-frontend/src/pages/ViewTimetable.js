import { useEffect, useState } from "react";
import API from "../services/api";
import TimetableTable from "../components/TimetableTable";

export default function ViewTimetable({
  academicYear,
  department,
  year,
  semester,
  refreshToken,
  onRefresh,
  canEdit = false,
  canExport = false
}) {
  const [slots, setSlots] = useState([]);
  const [message, setMessage] = useState("");
  const [swapMode, setSwapMode] = useState(false);
  const [selectedSlots, setSelectedSlots] = useState([]);

  const refreshTimetable = () => {
    onRefresh?.();
  };

  // Downloaded through the API so the login token is sent with the request.
  const exportTimetable = async () => {
    try {
      const res = await API.get("/export-timetable", {
        params: { academicYear, department, year: Number(year), semester: Number(semester) },
        responseType: "blob"
      });
      const filename = String(res.headers["content-disposition"] || "").match(/filename="([^"]+)"/)?.[1]
        || `${department}_${academicYear}_Y${year}_S${semester}_Timetable.xlsx`;
      const url = URL.createObjectURL(res.data);
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      link.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setMessage("Export failed");
    }
  };

  useEffect(() => {
    API.get("/timetable", {
      params: { academicYear, department, year: Number(year), semester: Number(semester) }
    })
      .then((res) => {
        const nextSlots = res.data.slots || [];
        setSlots(nextSlots);
        setMessage(
          nextSlots.length
            ? ""
            : `No timetable saved for ${academicYear} for this department/year/semester yet.`
        );
      })
      .catch((err) => {
        setSlots([]);
        setMessage(err.response?.data?.message || "Failed to load timetable");
      });
  }, [academicYear, department, refreshToken, semester, year]);

  useEffect(() => {
    setSwapMode(false);
    setSelectedSlots([]);
  }, [academicYear, department, semester, year]);

  const selectSwapSlot = async (slot) => {
    const exists = selectedSlots.some((selected) => selected.day === slot.day && selected.time === slot.time);
    const nextSelection = exists
      ? selectedSlots.filter((selected) => selected.day !== slot.day || selected.time !== slot.time)
      : [...selectedSlots, slot].slice(-2);

    setSelectedSlots(nextSelection);

    if (nextSelection.length !== 2) {
      setMessage("Select one more slot to swap with, or an empty slot to move the class into.");
      return;
    }

    if (!nextSelection[0].subject && !nextSelection[1].subject) {
      setMessage("Both selected slots are empty. Select at least one slot that has a class.");
      setSelectedSlots([]);
      return;
    }

    try {
      const res = await API.post("/swap-slots", {
        academicYear,
        department,
        year: Number(year),
        semester: Number(semester),
        first: { day: nextSelection[0].day, time: nextSelection[0].time },
        second: { day: nextSelection[1].day, time: nextSelection[1].time }
      });

      setMessage(res.data.message || "Slots swapped successfully.");
      setSelectedSlots([]);
      refreshTimetable();
    } catch (err) {
      setMessage(err.response?.data?.message || "Swap failed");
      setSelectedSlots([]);
    }
  };

  return (
    <div className="page-section">
      <div className="section-heading section-heading-row">
        <div>
          <p className="section-kicker">Weekly Grid</p>
          <h2>View Timetable</h2>
          <p className="section-copy">Viewing {academicYear} · {department}, Year {year}, Semester {semester}</p>
        </div>
        <div className="action-panel">
          {canEdit && (
            <button
              className={swapMode ? "primary-button" : "secondary-button"}
              onClick={() => {
                setSwapMode((value) => !value);
                setSelectedSlots([]);
                setMessage(!swapMode ? "Swap mode on. Select two slots; one of them can be empty." : "");
              }}
            >
              Swap Slots
            </button>
          )}
          {canExport && (
            <button className="secondary-button" onClick={exportTimetable}>
              Export Excel
            </button>
          )}
          <button className="secondary-button" onClick={refreshTimetable}>
            Refresh Timetable
          </button>
        </div>
      </div>

      {message && <p className="status-message">{message}</p>}
      <TimetableTable
        slots={slots}
        department={department}
        year={year}
        semester={semester}
        swapMode={swapMode}
        selectedSlots={selectedSlots}
        onCellSelect={selectSwapSlot}
      />
    </div>
  );
}
