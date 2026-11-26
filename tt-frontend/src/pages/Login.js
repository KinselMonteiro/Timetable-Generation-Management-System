import React, { useState } from "react";
import API from "../services/api";

function Login({ onLogin }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState("");

  const login = async (event) => {
    event.preventDefault();
    setMessage("");

    try {
      const res = await API.post("/auth/login", { email, password });
      onLogin({ ...res.data.user, token: res.data.token });
    } catch (err) {
      setMessage(err.response?.data?.message || "Login failed");
    }
  };

  return (
    <div className="login-page">
      <form className="login-card" onSubmit={login}>
        <h1>Login</h1>
        <p className="section-copy">
          Use an admin, teacher, or student account to open the correct dashboard.
        </p>

        <label className="selection-field">
          <span>Email</span>
          <input
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="name@dbce.com"
          />
        </label>

        <label className="selection-field">
          <span>Password</span>
          <input
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            placeholder="Enter password"
          />
        </label>

        <button className="primary-button" type="submit">Login</button>
        {message && <p className="status-message">{message}</p>}
      </form>
    </div>
  );
}

export default Login;
