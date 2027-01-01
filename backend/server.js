
const express = require("express");
const cors = require("cors");
require("dotenv").config();

const { poolPromise, isDbConfigured } = require("./src/config/db");
const unifiedReport = require("./src/routes/unifiedReport");
const app = express();

const portValue = process.env.BACKEND_PORT || process.env.PORT || "5000";
const PORT = Number(portValue);

if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
  throw new Error(`Invalid backend port: ${portValue}`);
}

// Allowed frontend origins
const allowedOrigins = (
  process.env.CORS_ORIGIN ||
  process.env.FRONTEND_URL ||
  ""
)
  .split(",")
  .map((item) => item.trim().replace(/\/$/, ""))
  .filter(Boolean);

// CORS configuration
const corsOptions = {
  origin: (origin, callback) => {
    // Allow Postman, server-to-server and same-origin requests
    if (!origin) {
      return callback(null, true);
    }

    // Allow configured frontend origins
    if (allowedOrigins.includes(origin.replace(/\/$/, ""))) {
      return callback(null, true);
    }

    console.warn("Blocked CORS origin:", origin);

    return callback(
      new Error(`CORS blocked for origin: ${origin}`)
    );
  },

  methods: [
    "GET",
    "POST",
    "PUT",
    "PATCH",
    "DELETE",
    "OPTIONS",
  ],

  allowedHeaders: [
    "Content-Type",
    "Authorization",
    "Accept",
    "X-Requested-With",
  ],

  credentials: true,

  optionsSuccessStatus: 204,
};

// Apply CORS before API routes
app.use(cors(corsOptions));

// Middleware
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Health check
app.get("/api/health", (_req, res) => {
  res.status(200).json({
    success: true,
    message: "Backend API is running",
  });
});

// API routes
app.use("/api", unifiedReport);

// 404 handler
app.use((req, res) => {
  res.status(404).json({
    success: false,
    message: "API endpoint not found",
  });
});

// Error handler
app.use((err, req, res, next) => {
  const message = err instanceof Error ? err.message : "Unknown error";
  console.error("Backend Error:", message);

  if (message.startsWith("CORS blocked")) {
    return res.status(403).json({
      success: false,
      message,
    });
  }

  if (err.type === "entity.parse.failed") {
    return res.status(400).json({
      success: false,
      message: "Invalid JSON request body",
    });
  }

  return res.status(500).json({
    success: false,
    message: "Internal server error",
  });
});

// Start server
async function startServer() {
  try {
    console.log("Allowed frontend origins:", allowedOrigins);

    if (isDbConfigured()) {
      await poolPromise;
      console.log("Database connected successfully");
    } else {
      console.log("DB credentials not configured");
    }

    await new Promise((resolve, reject) => {
      const server = app.listen(PORT, "0.0.0.0", () => {
        console.log(`Backend running on port ${PORT}`);
        console.log(`Health: http://localhost:${PORT}/api/health`);
        resolve();
      });

      server.once("error", reject);
    });
  } catch (error) {
    console.error("Server startup failed:", error.message);
    process.exit(1);
  }
}

startServer();
