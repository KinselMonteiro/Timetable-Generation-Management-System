const crypto = require("crypto");
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "..", ".env") });
const jwt = require("jsonwebtoken");

const TOKEN_LIFETIME = "12h";

// Without JWT_SECRET in .env, a random secret is used and everyone must log in again after a restart.
const secret = process.env.JWT_SECRET || crypto.randomBytes(32).toString("hex");
if (!process.env.JWT_SECRET) {
  console.warn("JWT_SECRET is not set in .env; logins will expire when the server restarts.");
}

function signToken(user) {
  return jwt.sign(
    { id: user.id, role: user.role, name: user.name, facultyName: user.facultyName || null },
    secret,
    { expiresIn: TOKEN_LIFETIME }
  );
}

function requireAuth(req, res, next) {
  const [scheme, token] = String(req.headers.authorization || "").split(" ");

  if (scheme !== "Bearer" || !token) {
    return res.status(401).json({ message: "Please log in" });
  }

  try {
    req.user = jwt.verify(token, secret);
    next();
  } catch (err) {
    res.status(401).json({ message: "Your session has expired. Please log in again." });
  }
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({ message: "You do not have permission to do this" });
    }
    next();
  };
}

module.exports = { signToken, requireAuth, requireRole };
