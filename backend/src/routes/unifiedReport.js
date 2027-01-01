const express = require("express");
const router = express.Router();
const { poolPromise, isDbConfigured } = require("../config/db");
router.use((_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});

// Dropdown options for the report filters, sourced from dbo.Unified_sample.
router.get("/filters", async (_req, res) => {
  try {
    if (!isDbConfigured()) {
      return res.status(503).json({
        success: false,
        message: "Dropdown options require a configured SQL Server database",
      });
    }

    const pool = await poolPromise;
    const result = await pool.request().execute("dbo.usp_Unified_GetFilters");
    const rows = result.recordset ?? [];
    const isOption = (value) => {
      const text = String(value ?? "").trim();
      return text !== "" && text.toUpperCase() !== "NA" && text !== "-1";
    };
    const values = (field) =>
      [
        ...new Set(
          rows
            .map((row) => row[field])
            .filter(isOption)
            .map((value) => String(value).trim()),
        ),
      ].sort((a, b) => a.localeCompare(b));
    const options = (field) =>
      values(field).map((value) => ({ id: value, name: value }));
    const beneficiaryKPIs = values("Beneficiary_Oriented_Status").map(
      (value) => ({
        id: value,
        name:
          value.toUpperCase() === "Y"
            ? "Beneficiary KPIs"
            : value.toUpperCase() === "N"
              ? "Non-Beneficiary KPIs"
              : value,
      }),
    );
    const criticalKPIs = values("Critical_KPI").map((value) => ({
      id: value,
      name:
        value.toUpperCase() === "Y"
          ? "Critical KPIs"
          : value.toUpperCase() === "N"
            ? "Non-Critical KPIs"
            : value,
    }));
    const sectoralKPIs = values("Sectoral_KPI_Status").map((value) => ({
      id: value,
      name:
        value.toUpperCase() === "Y"
          ? "Sectoral KPIs"
          : value.toUpperCase() === "N"
            ? "Non-Sectoral KPIs"
            : value,
    }));
    const targetKPIs = values("Target_Oriented").map((value) => ({
      id: value,
      name:
        value.toUpperCase() === "Y"
          ? "Target KPIs"
          : value.toUpperCase() === "N"
            ? "Non-Target KPIs"
            : value,
    }));

    const filterOptions = {
      periodicities: options("Data_Frequency"),
      granularities: options("Scheme_Granularity"),
      sectors: options("sector_name"),
      departments: options("dep_name"),
      schemes: options("scheme_name"),
      beneficiaryKPIs,
      criticalKPIs,
      sectoralKPIs,
      targetKPIs,
    };

    return res.status(200).json(filterOptions);
  } catch (error) {
    console.error("GET Unified Report Filters Error:", error.message);
    return res.status(500).json({
      success: false,
      message: "Unable to fetch dropdown options",
    });
  }
});


