import axios from "axios";

const api = axios.create({
  baseURL: "http://localhost:5003/api"
});

function getStoredToken() {
  try {
    return JSON.parse(localStorage.getItem("tt-user") || "null")?.token || null;
  } catch (err) {
    return null;
  }
}

api.interceptors.request.use((config) => {
  const token = getStoredToken();
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

// An expired or missing login sends the user back to the login page.
api.interceptors.response.use(
  (response) => response,
  (error) => {
    if (error.response?.status === 401 && !String(error.config?.url || "").includes("/auth/login")) {
      localStorage.removeItem("tt-user");
      window.location.reload();
    }
    return Promise.reject(error);
  }
);

export default api;
