import express from "express";
import dotenv from "dotenv";
import path from "path";
import { fileURLToPath } from "url";

dotenv.config();

const app = express();
const PORT = Number(process.env.PORT || 5173);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

app.disable("x-powered-by");
app.use(express.json({ limit: "200kb" }));

// Static frontend
app.use(express.static("public", { etag: true, maxAge: "1h" }));

function clamp(n, min, max) {
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

function parseLatLon(s) {
  const [latS, lonS] = String(s || "")
    .split(",")
    .map((x) => x?.trim());
  const lat = Number(latS);
  const lon = Number(lonS);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  return { lat, lon };
}

async function safeFetchJson(url, { headers, timeoutMs = 12000 } = {}) {
  const controller = new AbortController();
  const t = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { headers, signal: controller.signal });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`Upstream ${res.status}: ${text.slice(0, 200)}`);
    }
    return await res.json();
  } finally {
    clearTimeout(t);
  }
}

// Simple in-memory cache (good enough for demo/small deployments)
const cache = new Map();
function cacheGet(key) {
  const v = cache.get(key);
  if (!v) return null;
  if (Date.now() > v.expiresAt) {
    cache.delete(key);
    return null;
  }
  return v.value;
}
function cacheSet(key, value, ttlMs) {
  cache.set(key, { value, expiresAt: Date.now() + ttlMs });
}

app.get("/api/config", (req, res) => {
  res.json({
    ok: true,
    provider: "leaflet+osrm",
    notes:
      "Routing via OSRM demo server + Nominatim geocoding. No API key required.",
  });
});

// Geocoding (Nominatim - OpenStreetMap)
app.get("/api/geocode", async (req, res) => {
  try {
    const q = String(req.query.q || "").trim();
    if (q.length < 3) {
      return res.status(400).json({ ok: false, error: "Query too short." });
    }

    const limit = clamp(Number(req.query.limit || 5), 1, 10);
    const key = `geocode:${q.toLowerCase()}:${limit}`;
    const cached = cacheGet(key);
    if (cached) return res.json({ ok: true, results: cached, cached: true });

    const url =
      "https://nominatim.openstreetmap.org/search" +
      `?format=jsonv2&q=${encodeURIComponent(q)}` +
      `&addressdetails=1&limit=${limit}`;

    const data = await safeFetchJson(url, {
      headers: {
        "User-Agent": "SmartRouteOptimizer/1.0 (demo)",
        "Accept-Language": "en",
      },
    });

    const results = (Array.isArray(data) ? data : []).map((r) => ({
      displayName: r.display_name,
      lat: Number(r.lat),
      lon: Number(r.lon),
      type: r.type,
      class: r.class,
    }));

    cacheSet(key, results, 5 * 60 * 1000);
    res.json({ ok: true, results });
  } catch (e) {
    res.status(502).json({ ok: false, error: e?.message || "Geocode failed." });
  }
});

// Routing (OSRM)
// Supports start, dest, and optional stops:
//  - start: "lat,lon"
//  - dest:  "lat,lon"
//  - stops: "lat,lon|lat,lon|..."
app.get("/api/route", async (req, res) => {
  try {
    const start = String(req.query.start || "").trim();
    const dest = String(req.query.dest || "").trim();
    const stopsRaw = String(req.query.stops || "").trim();

    if (!start || !dest) {
      return res
        .status(400)
        .json({ ok: false, error: "Missing start or destination." });
    }

    const coords = [];

    const s = parseLatLon(start);
    const d = parseLatLon(dest);
    if (!s || !d) {
      return res.status(400).json({
        ok: false,
        error: "Invalid coordinates. Expected 'lat,lon'.",
      });
    }

    coords.push(s);
    if (stopsRaw) {
      const parts = stopsRaw.split("|").map((p) => p.trim()).filter(Boolean);
      for (const p of parts) {
        const st = parseLatLon(p);
        if (!st) {
          return res.status(400).json({
            ok: false,
            error: "Invalid stop coordinates. Expected 'lat,lon|lat,lon'.",
          });
        }
        coords.push(st);
      }
    }
    coords.push(d);

    if (coords.length < 2 || coords.length > 12) {
      return res.status(400).json({
        ok: false,
        error: "Too many waypoints (max 12 including start/destination).",
      });
    }

    const coordStr = coords.map((c) => `${c.lon},${c.lat}`).join(";");
    const url =
      "https://router.project-osrm.org/route/v1/driving/" +
      coordStr +
      "?alternatives=true&overview=full&geometries=geojson&steps=false";

    const key = `route:${url}`;
    const cached = cacheGet(key);
    if (cached) return res.json({ ok: true, ...cached, cached: true });

    const data = await safeFetchJson(url);
    if (data.code !== "Ok") {
      return res
        .status(502)
        .json({
          ok: false,
          error: data.message || "Route failed.",
        });
    }

    const routes = (data.routes || []).map((r) => ({
      distanceMeters: r.distance,
      durationSeconds: r.duration,
      geometry: r.geometry,
    }));

    const payload = { routes, waypoints: coords };
    cacheSet(key, payload, 2 * 60 * 1000);
    res.json({ ok: true, ...payload });
  } catch (e) {
    res.status(502).json({ ok: false, error: e?.message || "Route failed." });
  }
});

// SPA-ish fallback
app.get("*", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.listen(PORT, () => {
  console.log(`Smart Route Optimizer running on http://localhost:${PORT}`);
});

