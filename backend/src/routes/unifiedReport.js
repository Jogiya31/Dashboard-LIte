const express = require("express");
const router = express.Router();
const { sql, poolPromise, isDbConfigured } = require("../config/db");
router.use((_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});

function requestFilters(req) {
  const body = req.body?.filters ?? req.body ?? {};
  const query = { ...req.query, ...body };
  const value = (...keys) => keys.map((key) => query[key]).find((item) => item != null);
  const optional = (item) => {
    const text = String(item ?? "").trim();
    return !text || text.toUpperCase() === "ALL" ? null : text;
  };
  const classification = (item, yesLabel, noLabel) => {
    const text = String(item ?? "").trim().toLowerCase();
    if (!text || text === "all") return null;
    if (text === "y" || text === yesLabel.toLowerCase()) return "Y";
    if (text === "n" || text === noLabel.toLowerCase()) return "N";
    return undefined;
  };

  return {
    periodicity: optional(value("periodicity", "periodicities")),
    granularity: optional(value("granularity", "granularities")),
    sector: optional(value("sector", "sectors")),
    department: optional(value("department", "departments")),
    beneficiary: classification(value("beneficiaryKpi", "beneficiaryKPIs"), "Beneficiary KPIs", "Non-Beneficiary KPIs"),
    critical: classification(value("criticalKpi", "criticalKPIs"), "Critical KPIs", "Non-Critical KPIs"),
    sectoral: classification(value("sectoralKpi", "sectoralKPIs"), "Sectoral KPIs", "Non-Sectoral KPIs"),
    target: classification(value("targetKpi", "targetKPIs"), "Target KPIs", "Non-Target KPIs"),
  };
}

function addOverviewFilters(request, filters) {
  if ([filters.beneficiary, filters.critical, filters.sectoral, filters.target].includes(undefined)) {
    return false;
  }

  request
    .input("Periodicity", sql.VarChar(100), filters.periodicity)
    .input("Granularity", sql.VarChar(14), filters.granularity)
    .input("Sector", sql.VarChar(555), filters.sector)
    .input("Department", sql.VarChar(8000), filters.department)
    .input("Beneficiary", sql.Char(1), filters.beneficiary)
    .input("Critical", sql.Char(1), filters.critical)
    .input("Sectoral", sql.Char(1), filters.sectoral)
    .input("Target", sql.Char(1), filters.target);
  return true;
}

function toMetricRows(result, metricKeys) {
  const values = Object.fromEntries(metricKeys.map((key) => [key, 0]));
  for (const row of result.recordset ?? []) {
    const key = metricKeys.find((candidate) => candidate.toLowerCase() ===
      `${candidate.startsWith("granularity") ? "granularity" : "periodicity"}${String(row.ChartLabel ?? "").replace(/[^a-z0-9]/gi, "")}`.toLowerCase());
    if (key) values[key] += Number(row.ChartValue ?? 0);
  }
  return [values];
}

const granularityMetricKeys = [
  "granularityNational", "granularityState", "granularityDistrict",
  "granularityBelowDistrict", "granularityOthers", "granularityUnclassified",
];
const periodicityMetricKeys = [
  "periodicityDaily", "periodicityWeekly", "periodicityMonthly",
  "periodicityQuarterly", "periodicityHalfYearly", "periodicityYearly",
  "periodicityUnclassified",
];

// Dropdown options for the report filters, sourced from dbo.Unified_sample.
async function getFilters(_req, res) {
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
      values(field).map((value) => ({ value: value, label: value }));
    const beneficiaryKPIs = values("Beneficiary_Oriented_Status").map(
      (value) => ({
        value: value,
        label:
          value.toUpperCase() === "Y"
            ? "Beneficiary KPIs"
            : value.toUpperCase() === "N"
              ? "Non-Beneficiary KPIs"
              : value,
      }),
    );
    const criticalKPIs = values("Critical_KPI").map((value) => ({
      value: value,
      label:
        value.toUpperCase() === "Y"
          ? "Critical KPIs"
          : value.toUpperCase() === "N"
            ? "Non-Critical KPIs"
            : value,
    }));
    const sectoralKPIs = values("Sectoral_KPI_Status").map((value) => ({
      value: value,
      label:
        value.toUpperCase() === "Y"
          ? "Sectoral KPIs"
          : value.toUpperCase() === "N"
            ? "Non-Sectoral KPIs"
            : value,
    }));
    const targetKPIs = values("Target_Oriented").map((value) => ({
      value: value,
      label:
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
}

router.route("/filters").get(getFilters).post(getFilters);


// Overview Page APIs

async function getOverviewCount(req, res) {
  try {
    if (!isDbConfigured()) {
      return res.status(503).json({
        success: false,
        message: "Overview data requires a configured SQL Server database",
      });
    }
    // counts
    const pool = await poolPromise;
    const countResult = await pool
      .request()
      .execute("dbo.usp_Unified_GetTotalCounts");
    const counts = countResult.recordset?.[0];
    if (!counts) {
      throw new Error("The total-counts procedure returned no result row");
    }
    const countData = {
      schemes: { value: Number(counts.scheme_count ?? 0) },
      departments: { value: Number(counts.department_count ?? 0) },
      sectors: { value: Number(counts.sector_count ?? 0) },
      kpis: { value: Number(counts.kpi_count ?? 0) },
      criticalKpis: { value: Number(counts.critical_kpi_count ?? 0) },
      targetKpis: { value: Number(counts.target_kpi_count ?? 0) },
      sectoralKpis: { value: Number(counts.sectoral_kpi_count ?? 0) },
      beneficiaryKpis: { value: Number(counts.beneficiary_kpi_count ?? 0) },
      genderCategory: { value: Number(counts.gender_category_count ?? 0) },
      socialCategory: { value: Number(counts.social_category_count ?? 0) },
    };

    return res.status(200).json({
      datasets: {
        overview: {
          summary: countData,
        },
      },
    });
  } catch (error) {
    console.error("GET overview counts Error:", error.message);
    return res.status(500).json({
      success: false,
      message: "Unable to fetch overview data",
    });
  }
}

async function getOverviewPanel1(req, res) {
  try {
    if (!isDbConfigured()) {
      return res.status(503).json({
        success: false,
        message: "Overview data requires a configured SQL Server database",
      });
    }

    const pool = await poolPromise;
    const filters = requestFilters(req);
    const sectorRequest = pool.request();
    const departmentRequest = pool.request();
    if (!addOverviewFilters(sectorRequest, filters) || !addOverviewFilters(departmentRequest, filters)) {
      return res.status(400).json({
        success: false,
        message: "KPI filters must be All, Y/N, or a supported KPI filter label",
      });
    }

    // sector bar charts
    const sectorChart = await sectorRequest.execute("dbo.usp_Unified_GetOverviewSectorChart");
    const sectorChartData = (sectorChart.recordset ?? []).map((row) => ({
      sector: row.ChartLabel,
      schemes: Number(row.ChartValue ?? 0),
    }));

    // department bar charts
    const departmentChart = await departmentRequest.execute("dbo.usp_Unified_GetOverviewDepartmentChart");
    const departmentChartData = (departmentChart.recordset ?? []).map(
      (row) => ({
        department: row.ChartLabel,
        schemes: Number(row.ChartValue ?? 0),
      }),
    );

    const selectedRange = req.body?.selectedRange ?? req.query;
    const availableRange = req.body?.availableRange ?? selectedRange;
    const rangeValue = (range, key) =>
      typeof range?.[key] === "string" ? range[key] : "";

    return res.status(200).json({
      availableRange: {
        from: rangeValue(availableRange, "from"),
        to: rangeValue(availableRange, "to"),
      },
      datasets: {
        departments: {
          actual: departmentChartData,
        },
        sectors: {
          actual: sectorChartData,
        },
      },
      selectedRange: {
        from: rangeValue(selectedRange, "from"),
        to: rangeValue(selectedRange, "to"),
      },
    });
  } catch (error) {
    console.error("GET Overview Panel 1 Error:", error.message);
    return res.status(500).json({
      success: false,
      message: "Unable to fetch overview data",
    });
  }
}

async function getOverviewPanel2(req, res) {
  try {
    if (!isDbConfigured()) {
      return res.status(503).json({
        success: false,
        message: "Overview data requires a configured SQL Server database",
      });
    }

    const pool = await poolPromise;
    const filters = requestFilters(req);
    const granularityRequest = pool.request();
    const periodicityRequest = pool.request();
    if (!addOverviewFilters(granularityRequest, filters) || !addOverviewFilters(periodicityRequest, filters)) {
      return res.status(400).json({
        success: false,
        message: "KPI filters must be All, Y/N, or a supported KPI filter label",
      });
    }

    // Granularity donut chart
    const granularityChart = await granularityRequest.execute("dbo.usp_Unified_GetOverviewGranularityChart");
    const granularityChartData = toMetricRows(granularityChart, granularityMetricKeys);

    // periodicity donut chart
    const periodicityChart = await periodicityRequest.execute("dbo.usp_Unified_GetOverviewPeriodicityChart");
    const periodicityChartData = toMetricRows(periodicityChart, periodicityMetricKeys);

    const selectedRange = req.body?.selectedRange ?? req.query;
    const availableRange = req.body?.availableRange ?? selectedRange;
    const rangeValue = (range, key) =>
      typeof range?.[key] === "string" ? range[key] : "";

    return res.status(200).json({
      availableRange: {
        from: rangeValue(availableRange, "from"),
        to: rangeValue(availableRange, "to"),
      },
      datasets: {
        granularity: {
          actual: granularityChartData,
        },
        periodicity: {
          actual: periodicityChartData,
        }
      },
      selectedRange: {
        from: rangeValue(selectedRange, "from"),
        to: rangeValue(selectedRange, "to"),
      },
    });
  } catch (error) {
    console.error("GET Overview Panel 2 Error:", error.message);
    return res.status(500).json({
      success: false,
      message: "Unable to fetch overview data",
    });
  }
}

async function getOverviewPanel3(req, res) {
  try {
    if (!isDbConfigured()) {
      return res.status(503).json({
        success: false,
        message: "Overview data requires a configured SQL Server database",
      });
    }

    const pool = await poolPromise;
    const filters = requestFilters(req);
    const schemeRequest = pool.request();
    if (!addOverviewFilters(schemeRequest, filters)) {
      return res.status(400).json({
        success: false,
        message: "KPI filters must be All, Y/N, or a supported KPI filter label",
      });
    }

    // SchemeKpis bar chart
    const schemeKpisChart = await schemeRequest.execute("dbo.usp_Unified_GetOverviewSchemeKpisChart");
    const schemeKpisChartData = (schemeKpisChart.recordset ?? []).map(
      (row) => ({
        scheme: row.ChartLabel,
        kpis: Number(row.ChartValue ?? 0),
      }),
    );

    const selectedRange = req.body?.selectedRange ?? req.query;
    const availableRange = req.body?.availableRange ?? selectedRange;
    const rangeValue = (range, key) =>
      typeof range?.[key] === "string" ? range[key] : "";

    return res.status(200).json({
      availableRange: {
        from: rangeValue(availableRange, "from"),
        to: rangeValue(availableRange, "to"),
      },
      datasets: {
        schemes: {
          actual: schemeKpisChartData,
        },
      },
      selectedRange: {
        from: rangeValue(selectedRange, "from"),
        to: rangeValue(selectedRange, "to"),
      },
    });
  } catch (error) {
    console.error("GET Overview Panel 3 Error:", error.message);
    return res.status(500).json({
      success: false,
      message: "Unable to fetch overview data",
    });
  }
}

// The dashboard posts its filter state; GET also supports direct URL checks.
router.route("/overview/counts").get(getOverviewCount).post(getOverviewCount);
router.route("/overview/panel1").get(getOverviewPanel1).post(getOverviewPanel1);
router.route("/overview/panel2").get(getOverviewPanel2).post(getOverviewPanel2);
router.route("/overview/panel3").get(getOverviewPanel3).post(getOverviewPanel3);


// National Page KPIs

async function getNationalPanel1(req, res) {
  try {
    if (!isDbConfigured()) {
      return res.status(503).json({
        success: false,
        message: "Overview data requires a configured SQL Server database",
      });
    }

    const pool = await poolPromise;
    const filters = requestFilters(req);
    const nationalRequest = pool.request();
    
    if (!addOverviewFilters(sectorRequest, filters) || !addOverviewFilters(departmentRequest, filters)) {
      return res.status(400).json({
        success: false,
        message: "KPI filters must be All, Y/N, or a supported KPI filter label",
      });
    }

    // National bar charts
    const nationalChart = await nationalRequest.execute("dbo.usp_Unified_GetNationalNumericalChart");
    const sectorChartData = (nationalChart.recordset ?? []).map((row) => ({
      kpis: row.ChartLabel,
      schemes: Number(row.ChartValue ?? 0),
    }));

    const selectedRange = req.body?.selectedRange ?? req.query;
    const availableRange = req.body?.availableRange ?? selectedRange;
    const rangeValue = (range, key) =>
      typeof range?.[key] === "string" ? range[key] : "";

    return res.status(200).json({
      availableRange: {
        from: rangeValue(availableRange, "from"),
        to: rangeValue(availableRange, "to"),
      },
      datasets: {
        departments: {
          actual: departmentChartData,
        },
        sectors: {
          actual: sectorChartData,
        },
      },
      selectedRange: {
        from: rangeValue(selectedRange, "from"),
        to: rangeValue(selectedRange, "to"),
      },
    });
  } catch (error) {
    console.error("GET Overview Panel 1 Error:", error.message);
    return res.status(500).json({
      success: false,
      message: "Unable to fetch overview data",
    });
  }
}

router.route("/national/panel1").get(getNationalPanel1).post(getNationalPanel1);





module.exports = router;
