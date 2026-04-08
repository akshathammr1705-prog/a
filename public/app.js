const els = {
  form: document.getElementById("routeForm"),
  startInput: document.getElementById("startInput"),
  destInput: document.getElementById("destInput"),
  startSuggestions: document.getElementById("startSuggestions"),
  destSuggestions: document.getElementById("destSuggestions"),
  stopsContainer: document.getElementById("stopsContainer"),
  btnAddStop: document.getElementById("btnAddStop"),
  btnOptimize: document.getElementById("btnOptimize"),
  btnClear: document.getElementById("btnClear"),
  btnSwap: document.getElementById("btnSwap"),
  btnLocate: document.getElementById("btnLocate"),
  statusText: document.getElementById("statusText"),
  providerBadge: document.getElementById("providerBadge"),
  cacheBadge: document.getElementById("cacheBadge"),
  routesList: document.getElementById("routesList"),
  chipSelected: document.getElementById("chipSelected"),
  vehicleTypeInput: document.getElementById("vehicleTypeInput"),
  efficiencyInput: document.getElementById("efficiencyInput"),
  fuelPriceInput: document.getElementById("fuelPriceInput"),
  btnSave: document.getElementById("btnSave"),
  btnExport: document.getElementById("btnExport"),
  savedList: document.getElementById("savedList"),
  btnClearSaved: document.getElementById("btnClearSaved"),
};

const STORAGE_KEY = "sro.savedRoutes.v1";
const VEHICLE_CONFIG = {
  bike: { label: "Bike", usesFuel: true, lPer100km: 3.5, durationFactor: 0.9 },
  car: { label: "Car", usesFuel: true, lPer100km: 8.0, durationFactor: 1.0 },
  bus: { label: "Bus", usesFuel: true, lPer100km: 14.0, durationFactor: 1.25 },
  truck: { label: "Truck", usesFuel: true, lPer100km: 20.0, durationFactor: 1.45 },
  tractor: { label: "Tractor", usesFuel: true, lPer100km: 12.0, durationFactor: 2.1 },
  train: { label: "Train", usesFuel: false, speedKmh: 65 },
  bicycle: { label: "Bicycle", usesFuel: false, speedKmh: 15 },
  walk: { label: "Walk", usesFuel: false, speedKmh: 5 },
};
const ALT_ROUTE_COLORS = ["#3b82f6", "#8b5cf6", "#06b6d4", "#f59e0b", "#ef4444"];

const state = {
  map: null,
  markers: { start: null, dest: null, stops: [] },
  routeLayers: [],
  bestRouteIndex: -1,
  selectedRouteIndex: -1,
  lastRoutesPayload: null,
  saved: [],
  // input -> { lat, lon, displayName }
  picked: new WeakMap(),
  // stop inputs array
  stopInputs: [],
};

function setStatus(msg, { cached = false } = {}) {
  els.statusText.textContent = msg;
  els.cacheBadge.hidden = !cached;
}

function fmtKm(meters) {
  const km = meters / 1000;
  if (km < 10) return `${km.toFixed(2)} km`;
  if (km < 100) return `${km.toFixed(1)} km`;
  return `${km.toFixed(0)} km`;
}

function fmtDuration(seconds) {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h <= 0) return `${m} min`;
  return `${h}h ${m}m`;
}

function toNumberOrNull(s) {
  const v = Number(String(s ?? "").replace(",", ".").trim());
  return Number.isFinite(v) ? v : null;
}

function computeFuelLiters(distanceMeters, lPer100km) {
  const km = distanceMeters / 1000;
  return (km * lPer100km) / 100;
}

function getVehicleKey() {
  return String(els.vehicleTypeInput?.value || "car");
}

function getVehicleCfg() {
  return VEHICLE_CONFIG[getVehicleKey()] || VEHICLE_CONFIG.car;
}

function getEfficiencyLPer100() {
  const cfg = getVehicleCfg();
  const fallback = cfg.lPer100km ?? VEHICLE_CONFIG.car.lPer100km;
  return Math.max(0.1, toNumberOrNull(els.efficiencyInput.value) ?? fallback);
}

function estimateDurationSeconds(distanceMeters, baseDurationSeconds) {
  const cfg = getVehicleCfg();
  if (cfg.usesFuel) {
    return Math.max(1, Math.round(baseDurationSeconds * (cfg.durationFactor || 1)));
  }
  const km = distanceMeters / 1000;
  const speed = Math.max(1, Number(cfg.speedKmh || 5));
  return Math.round((km / speed) * 3600);
}

function fmtLiters(l) {
  if (!Number.isFinite(l)) return "—";
  if (l < 10) return `${l.toFixed(2)} L`;
  return `${l.toFixed(1)} L`;
}

function fmtMoney(v) {
  if (!Number.isFinite(v)) return null;
  // Keep it simple and locale-neutral; user can interpret their currency.
  if (v < 1000) return v.toFixed(0);
  return v.toFixed(0);
}

function escapeHtml(s) {
  return String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function debounce(fn, ms) {
  let t = null;
  return (...args) => {
    if (t) clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

async function apiGet(path, params) {
  const url = new URL(path, window.location.origin);
  for (const [k, v] of Object.entries(params || {})) {
    if (v === undefined || v === null || v === "") continue;
    url.searchParams.set(k, String(v));
  }
  const res = await fetch(url);
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

function refreshProvider() {
  // Frontend is intentionally keyless and provider-fixed.
  els.providerBadge.textContent = "LEAFLET+OSRM";
}

function updateFuelFieldsUI() {
  const cfg = getVehicleCfg();
  const fuelInputsEnabled = cfg.usesFuel;
  els.efficiencyInput.disabled = !fuelInputsEnabled;
  els.fuelPriceInput.disabled = !fuelInputsEnabled;

  if (!fuelInputsEnabled) {
    els.efficiencyInput.title = `${cfg.label} does not use fuel estimation in this app.`;
    els.fuelPriceInput.title = `${cfg.label} does not use fuel cost estimation in this app.`;
  } else {
    els.efficiencyInput.title = "Fuel efficiency in L/100km.";
    els.fuelPriceInput.title = "Used to estimate trip fuel cost.";
  }
}

function closeSuggestions(box) {
  box.dataset.open = "false";
  box.innerHTML = "";
}

function openSuggestions(box, items) {
  if (!items.length) {
    closeSuggestions(box);
    return;
  }
  box.dataset.open = "true";
  box.innerHTML = items
    .map(
      (it, idx) => `
      <div class="suggestion" role="option" data-idx="${idx}">
        ${escapeHtml(it.displayName)}
      </div>
    `
    )
    .join("");
}

function attachAutocomplete(inputEl, suggestionsEl) {
  const run = debounce(async () => {
    const q = inputEl.value.trim();
    if (q.length < 3) {
      closeSuggestions(suggestionsEl);
      return;
    }
    try {
      const data = await apiGet("/api/geocode", { q, limit: 6 });
      openSuggestions(suggestionsEl, data.results || []);
      suggestionsEl._items = data.results || [];
    } catch {
      closeSuggestions(suggestionsEl);
    }
  }, 220);

  inputEl.addEventListener("input", () => {
    // If user edits after a pick, clear the pick.
    state.picked.delete(inputEl);
    run();
  });

  inputEl.addEventListener("blur", () => {
    // Give click handler time to fire
    setTimeout(() => closeSuggestions(suggestionsEl), 140);
  });

  suggestionsEl.addEventListener("mousedown", (e) => {
    const target = e.target.closest(".suggestion");
    if (!target) return;
    e.preventDefault();
    const idx = Number(target.dataset.idx);
    const item = suggestionsEl._items?.[idx];
    if (!item) return;
    state.picked.set(inputEl, item);
    inputEl.value = item.displayName;
    closeSuggestions(suggestionsEl);
  });
}

function initMap() {
  const map = L.map("map", { zoomControl: true }).setView([12.9716, 77.5946], 11);
  state.map = map;

  // OSM tiles (no key required)
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  }).addTo(map);
}

function clearRoutesFromMap() {
  for (const layer of state.routeLayers) layer.remove();
  state.routeLayers = [];
  state.bestRouteIndex = -1;
  state.selectedRouteIndex = -1;
  state.lastRoutesPayload = null;
  els.routesList.innerHTML = "";
  els.btnSave.disabled = true;
  els.btnExport.disabled = true;
  els.chipSelected.hidden = true;
  els.chipSelected.textContent = "";
}

function setMarkers({ start, dest, stops }) {
  const map = state.map;
  const mkIcon = (color) =>
    L.divIcon({
      className: "",
      html: `<div style="
        width:14px;height:14px;border-radius:50%;
        background:${color};
        box-shadow:0 0 0 3px rgba(255,255,255,0.18), 0 12px 24px rgba(0,0,0,0.35);
        border:1px solid rgba(255,255,255,0.65);
      "></div>`,
      iconSize: [14, 14],
      iconAnchor: [7, 7],
    });

  const place = (existing, lat, lon, color, title) => {
    const ll = [lat, lon];
    if (existing) {
      existing.setLatLng(ll);
      existing.setIcon(mkIcon(color));
      existing.bindTooltip(title, { direction: "top" });
      return existing;
    }
    return L.marker(ll, { icon: mkIcon(color), keyboard: false })
      .addTo(map)
      .bindTooltip(title, { direction: "top" });
  };

  state.markers.start = place(
    state.markers.start,
    start.lat,
    start.lon,
    "#5eead4",
    "Start"
  );
  state.markers.dest = place(
    state.markers.dest,
    dest.lat,
    dest.lon,
    "#fb7185",
    "Destination"
  );

  // Stops
  const prev = state.markers.stops;
  const next = [];
  for (let i = 0; i < stops.length; i++) {
    const st = stops[i];
    next.push(place(prev[i], st.lat, st.lon, "#fbbf24", `Stop ${i + 1}`));
  }
  for (let i = stops.length; i < prev.length; i++) prev[i].remove();
  state.markers.stops = next;
}

function fitToBounds(geojsonLines) {
  const map = state.map;
  const bounds = L.latLngBounds([]);
  for (const line of geojsonLines) {
    for (const [lon, lat] of line.coordinates || []) bounds.extend([lat, lon]);
  }
  if (bounds.isValid()) map.fitBounds(bounds.pad(0.15));
}

function renderRoutes(payload) {
  clearRoutesFromMap();
  state.lastRoutesPayload = payload;

  const lPer100 = getEfficiencyLPer100();
  const price = toNumberOrNull(els.fuelPriceInput.value);
  const vehicle = getVehicleCfg();

  const routes = payload.routes || [];
  if (!routes.length) {
    setStatus("No routes found.");
    els.routesList.innerHTML =
      '<div class="routeCard"><div class="routeCard__title">No routes found</div><div style="margin-top:8px;font-size:12px;color:rgba(255,255,255,0.7)">Try changing start, destination, or stops.</div></div>';
    return;
  }

  const withFuel = routes.map((r, idx) => {
    const durationSeconds = estimateDurationSeconds(r.distanceMeters, r.durationSeconds);
    const liters = vehicle.usesFuel ? computeFuelLiters(r.distanceMeters, lPer100) : null;
    const cost =
      vehicle.usesFuel && Number.isFinite(price) && Number.isFinite(liters)
        ? liters * price
        : null;
    return { ...r, idx, liters, cost, adjustedDurationSeconds: durationSeconds };
  });

  // Best route = minimum fuel (same as minimum distance when L/100km is constant)
  withFuel.sort((a, b) => a.liters - b.liters);
  const bestIdx = withFuel[0].idx;
  state.bestRouteIndex = bestIdx;
  state.selectedRouteIndex = bestIdx;

  // Map layers
  const layers = [];
  for (let i = 0; i < routes.length; i++) {
    const r = routes[i];
    const coords = (r.geometry?.coordinates || []).map(([lon, lat]) => [lat, lon]);
    const isBest = i === bestIdx;
    const altColor = ALT_ROUTE_COLORS[i % ALT_ROUTE_COLORS.length];
    const poly = L.polyline(coords, {
      color: isBest ? "#22c55e" : altColor,
      weight: isBest ? 7 : 5,
      opacity: isBest ? 0.95 : 0.8,
      lineCap: "round",
    }).addTo(state.map);
    layers.push(poly);
  }
  state.routeLayers = layers;

  fitToBounds(routes.map((r) => r.geometry));

  // Side cards
  const cards = routes
    .map((r, idx) => {
      const liters = computeFuelLiters(r.distanceMeters, lPer100);
      const adjustedDurationSeconds = estimateDurationSeconds(
        r.distanceMeters,
        r.durationSeconds
      );
      const litersForRoute = vehicle.usesFuel
        ? computeFuelLiters(r.distanceMeters, lPer100)
        : null;
      const cost =
        vehicle.usesFuel && Number.isFinite(price) && Number.isFinite(litersForRoute)
          ? litersForRoute * price
          : null;
      const isBest = idx === bestIdx;
      const isSelected = idx === state.selectedRouteIndex;
      const costStr = cost === null ? "" : ` • Cost ~ ${fmtMoney(cost)}`;
      const fuelBlock = vehicle.usesFuel
        ? `
            <div class="kv" title="Fuel consumption estimate">
              <div class="kv__k">Fuel</div>
              <div class="kv__v">${fmtLiters(litersForRoute)}</div>
            </div>
            <div class="kv" title="Fuel cost estimate (optional)">
              <div class="kv__k">Notes</div>
              <div class="kv__v">${
                cost === null ? "Add fuel price for cost" : `Cost ~ ${fmtMoney(cost)}`
              }</div>
            </div>
          `
        : `
            <div class="kv" title="Mode information">
              <div class="kv__k">Mode</div>
              <div class="kv__v">${escapeHtml(vehicle.label)}</div>
            </div>
            <div class="kv" title="Fuel note">
              <div class="kv__k">Fuel</div>
              <div class="kv__v">Not applicable</div>
            </div>
          `;
      return `
        <div class="routeCard ${isBest ? "routeCard--best" : ""} ${
          isSelected ? "routeCard--selected" : ""
        }" data-idx="${idx}" role="button" tabindex="0"
          title="Click to preview this route on the map">
          <div class="routeCard__top">
            <div class="routeCard__title">Route ${idx + 1}</div>
            ${isBest ? `<div class="routeCard__tag">Most fuel‑efficient</div>` : ""}
          </div>
          <div class="routeCard__grid">
            <div class="kv" title="Total distance">
              <div class="kv__k">Distance</div>
              <div class="kv__v">${fmtKm(r.distanceMeters)}</div>
            </div>
            <div class="kv" title="Estimated drive time">
              <div class="kv__k">Time</div>
              <div class="kv__v">${fmtDuration(adjustedDurationSeconds)}</div>
            </div>
            ${fuelBlock}
          </div>
          <div style="margin-top:8px;font-size:11px;color:rgba(255,255,255,0.65)">
            ${
              vehicle.usesFuel
                ? `Vehicle: ${escapeHtml(vehicle.label)} • Efficiency used: ${lPer100.toFixed(
                    1
                  )} L/100km${costStr}`
                : `Vehicle: ${escapeHtml(vehicle.label)} • Fuel/cost not applicable`
            }
          </div>
        </div>
      `;
    })
    .join("");
  els.routesList.innerHTML = cards;

  els.btnSave.disabled = false;
  els.btnExport.disabled = false;

  updateSelectedChip();
}

function updateSelectedChip() {
  const idx = state.selectedRouteIndex;
  if (idx < 0 || !state.lastRoutesPayload) {
    els.chipSelected.hidden = true;
    return;
  }
  const r = state.lastRoutesPayload.routes[idx];
  if (!r) return;
  const lPer100 = getEfficiencyLPer100();
  const vehicle = getVehicleCfg();
  const adjustedDurationSeconds = estimateDurationSeconds(r.distanceMeters, r.durationSeconds);
  if (vehicle.usesFuel) {
    const liters = computeFuelLiters(r.distanceMeters, lPer100);
    els.chipSelected.textContent = `Selected: Route ${idx + 1} • ${fmtKm(
      r.distanceMeters
    )} • ${fmtDuration(adjustedDurationSeconds)} • ${fmtLiters(liters)}`;
  } else {
    els.chipSelected.textContent = `Selected: Route ${idx + 1} • ${fmtKm(
      r.distanceMeters
    )} • ${fmtDuration(adjustedDurationSeconds)} • ${vehicle.label}`;
  }
  els.chipSelected.hidden = false;
}

function selectRoute(idx) {
  const routes = state.lastRoutesPayload?.routes || [];
  if (idx < 0 || idx >= routes.length) return;
  state.selectedRouteIndex = idx;

  for (let i = 0; i < state.routeLayers.length; i++) {
    const layer = state.routeLayers[i];
    const isBest = i === state.bestRouteIndex;
    const isSel = i === idx;
    const altColor = ALT_ROUTE_COLORS[i % ALT_ROUTE_COLORS.length];
    layer.setStyle({
      color: isSel ? "#60a5fa" : isBest ? "#22c55e" : altColor,
      weight: isSel ? 8 : isBest ? 7 : 5,
      opacity: isSel ? 0.95 : isBest ? 0.95 : 0.8,
    });
  }

  // Card selection visuals
  for (const el of els.routesList.querySelectorAll(".routeCard")) {
    el.classList.toggle("routeCard--selected", Number(el.dataset.idx) === idx);
  }

  updateSelectedChip();
}

function downloadText(filename, text, mime) {
  const blob = new Blob([text], { type: mime || "text/plain;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(a.href);
    a.remove();
  }, 0);
}

function loadSaved() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    state.saved = raw ? JSON.parse(raw) : [];
  } catch {
    state.saved = [];
  }
  renderSaved();
}

function persistSaved() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state.saved));
}

function renderSaved() {
  if (!state.saved.length) {
    els.savedList.innerHTML =
      '<div style="font-size:12px;color:rgba(255,255,255,0.6)">No saved routes yet.</div>';
    return;
  }

  els.savedList.innerHTML = state.saved
    .slice()
    .reverse()
    .map((r) => {
      return `
        <div class="savedItem">
          <div>
            <div class="savedItem__name">${escapeHtml(r.name)}</div>
            <div class="savedItem__meta">
              ${escapeHtml(r.when)} • ${escapeHtml(r.distance)} • ${escapeHtml(r.fuel)}
            </div>
          </div>
          <div class="savedItem__actions">
            <button class="btn btn--small btn--ghost" data-action="load" data-id="${escapeHtml(
              r.id
            )}" title="Load on map">Load</button>
            <button class="btn btn--small btn--ghost btn--danger" data-action="delete" data-id="${escapeHtml(
              r.id
            )}" title="Delete saved route">Delete</button>
          </div>
        </div>
      `;
    })
    .join("");
}

function nowStamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}`;
}

function makeId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function addStopRow(initialValue = "") {
  const row = document.createElement("div");
  row.className = "stopRow";

  const combo = document.createElement("div");
  combo.className = "combo";

  const input = document.createElement("input");
  input.className = "input";
  input.placeholder = "Stop (optional)";
  input.value = initialValue;
  input.title = "Optional stop between start and destination";

  const sug = document.createElement("div");
  sug.className = "suggestions";
  sug.setAttribute("role", "listbox");

  combo.appendChild(input);
  combo.appendChild(sug);

  const btnRemove = document.createElement("button");
  btnRemove.type = "button";
  btnRemove.className = "btn btn--small btn--ghost btn--danger";
  btnRemove.textContent = "Remove";
  btnRemove.title = "Remove this stop";

  btnRemove.addEventListener("click", () => {
    const idx = state.stopInputs.indexOf(input);
    if (idx >= 0) state.stopInputs.splice(idx, 1);
    row.remove();
  });

  row.appendChild(combo);
  row.appendChild(btnRemove);

  els.stopsContainer.appendChild(row);
  state.stopInputs.push(input);
  attachAutocomplete(input, sug);
}

async function resolvePointFromInput(inputEl) {
  const picked = state.picked.get(inputEl);
  if (picked && Number.isFinite(picked.lat) && Number.isFinite(picked.lon)) {
    return picked;
  }
  const q = inputEl.value.trim();
  if (q.length < 3) throw new Error("Please enter a valid location.");
  const data = await apiGet("/api/geocode", { q, limit: 1 });
  const best = data.results?.[0];
  if (!best) throw new Error(`No match found for "${q}".`);
  state.picked.set(inputEl, best);
  inputEl.value = best.displayName;
  return best;
}

async function optimize() {
  setStatus("Finding best routes…");
  els.btnOptimize.disabled = true;
  els.btnSave.disabled = true;
  els.btnExport.disabled = true;
  try {
    const start = await resolvePointFromInput(els.startInput);
    const dest = await resolvePointFromInput(els.destInput);
    const stops = [];
    for (const s of state.stopInputs) {
      const txt = s.value.trim();
      if (!txt) continue;
      const st = await resolvePointFromInput(s);
      stops.push(st);
    }

    // Markers first (nice UX even before routes arrive)
    setMarkers({ start, dest, stops });

    const startParam = `${start.lat},${start.lon}`;
    const destParam = `${dest.lat},${dest.lon}`;
    const stopsParam =
      stops.length > 0 ? stops.map((p) => `${p.lat},${p.lon}`).join("|") : "";

    const routeData = await apiGet("/api/route", {
      start: startParam,
      dest: destParam,
      stops: stopsParam,
    });

    renderRoutes(routeData);
    refreshProvider();
    setStatus(
      `Found ${routeData.routes?.length || 0} route option(s).`,
      { cached: Boolean(routeData.cached) }
    );
  } catch (e) {
    setStatus(e?.message || "Failed to optimize route.");
  } finally {
    els.btnOptimize.disabled = false;
  }
}

function clearAll() {
  clearRoutesFromMap();
  setStatus("Cleared.");
}

function swapStartDest() {
  const s = els.startInput.value;
  els.startInput.value = els.destInput.value;
  els.destInput.value = s;
  const pS = state.picked.get(els.startInput);
  const pD = state.picked.get(els.destInput);
  if (pS) state.picked.set(els.destInput, pS);
  if (pD) state.picked.set(els.startInput, pD);
  clearAll();
}

async function locate() {
  if (!navigator.geolocation) {
    setStatus("Geolocation not available in this browser.");
    return;
  }
  setStatus("Getting your location…");
  els.btnLocate.disabled = true;
  try {
    const pos = await new Promise((resolve, reject) => {
      navigator.geolocation.getCurrentPosition(resolve, reject, {
        enableHighAccuracy: true,
        timeout: 10000,
        maximumAge: 30000,
      });
    });
    const lat = pos.coords.latitude;
    const lon = pos.coords.longitude;

    // Reverse geocode is optional; we keep it simple and just use coordinates
    const label = `Current location (${lat.toFixed(5)}, ${lon.toFixed(5)})`;
    els.startInput.value = label;
    state.picked.set(els.startInput, { displayName: label, lat, lon });
    state.map.setView([lat, lon], Math.max(13, state.map.getZoom()));
    setStatus("Start updated to your current location.");
  } catch {
    setStatus("Could not get your location (permission/timeout).");
  } finally {
    els.btnLocate.disabled = false;
  }
}

function saveSelected() {
  const idx = state.selectedRouteIndex;
  const payload = state.lastRoutesPayload;
  if (!payload || idx < 0) return;
  const r = payload.routes?.[idx];
  if (!r) return;

  const lPer100 = getEfficiencyLPer100();
  const vehicle = getVehicleCfg();
  const liters = vehicle.usesFuel ? computeFuelLiters(r.distanceMeters, lPer100) : null;
  const name = `${els.startInput.value.trim()} → ${els.destInput.value.trim()}`;

  const item = {
    id: makeId(),
    when: nowStamp(),
    name: name.slice(0, 120),
    distance: fmtKm(r.distanceMeters),
    distanceMeters: r.distanceMeters,
    durationSeconds: r.durationSeconds,
    fuel: vehicle.usesFuel ? fmtLiters(liters) : "Not applicable",
    routeIndex: idx,
    geometry: r.geometry,
    waypoints: payload.waypoints,
    efficiencyLPer100km: vehicle.usesFuel ? lPer100 : null,
    vehicleType: getVehicleKey(),
  };
  state.saved.push(item);
  persistSaved();
  renderSaved();
  setStatus("Route saved to this browser.");
}

function exportSelected() {
  const idx = state.selectedRouteIndex;
  const payload = state.lastRoutesPayload;
  if (!payload || idx < 0) return;
  const r = payload.routes?.[idx];
  if (!r) return;

  const lPer100 = getEfficiencyLPer100();
  const vehicle = getVehicleCfg();
  const liters = vehicle.usesFuel ? computeFuelLiters(r.distanceMeters, lPer100) : null;
  const adjustedDurationSeconds = estimateDurationSeconds(r.distanceMeters, r.durationSeconds);

  const summary = {
    exportedAt: new Date().toISOString(),
    name: `${els.startInput.value.trim()} → ${els.destInput.value.trim()}`.slice(0, 180),
    routeIndex: idx,
    distanceMeters: r.distanceMeters,
    durationSeconds: adjustedDurationSeconds,
    fuelEstimate: {
      vehicleType: getVehicleKey(),
      efficiencyLPer100km: vehicle.usesFuel ? lPer100 : null,
      applies: vehicle.usesFuel,
      liters,
    },
    waypoints: payload.waypoints,
  };

  const fc = {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        properties: {
          name: summary.name,
          routeIndex: idx,
          distanceMeters: r.distanceMeters,
          durationSeconds: adjustedDurationSeconds,
          liters,
        },
        geometry: r.geometry,
      },
    ],
  };

  const base = `smart-route-${Date.now()}`;
  downloadText(`${base}.summary.json`, JSON.stringify(summary, null, 2), "application/json");
  downloadText(`${base}.geojson`, JSON.stringify(fc, null, 2), "application/geo+json");
  setStatus("Exported GeoJSON + summary JSON.");
}

function loadSavedOnMap(id) {
  const item = state.saved.find((x) => x.id === id);
  if (!item) return;
  clearRoutesFromMap();

  const routes = [
    {
      distanceMeters: Number(item.distanceMeters) || 0,
      durationSeconds: 0,
      geometry: item.geometry,
    },
  ];
  const payload = { routes, waypoints: item.waypoints || [] };
  state.lastRoutesPayload = payload;
  state.bestRouteIndex = 0;
  state.selectedRouteIndex = 0;

  const coords = (item.geometry?.coordinates || []).map(([lon, lat]) => [lat, lon]);
  const poly = L.polyline(coords, {
    color: "#22c55e",
    weight: 7,
    opacity: 0.95,
    lineCap: "round",
  }).addTo(state.map);
  state.routeLayers = [poly];

  fitToBounds([item.geometry]);
  updateSelectedChip();
  setStatus("Loaded saved route.");
}

function deleteSaved(id) {
  state.saved = state.saved.filter((x) => x.id !== id);
  persistSaved();
  renderSaved();
  setStatus("Deleted saved route.");
}

async function init() {
  initMap();
  attachAutocomplete(els.startInput, els.startSuggestions);
  attachAutocomplete(els.destInput, els.destSuggestions);
  addStopRow();
  loadSaved();

  try {
    refreshProvider();
  } catch {
    // ignore
  }

  els.form.addEventListener("submit", (e) => {
    e.preventDefault();
    optimize();
  });

  els.btnClear.addEventListener("click", clearAll);
  els.btnSwap.addEventListener("click", swapStartDest);
  els.btnLocate.addEventListener("click", locate);
  els.btnAddStop.addEventListener("click", () => addStopRow());
  els.btnSave.addEventListener("click", saveSelected);
  els.btnExport.addEventListener("click", exportSelected);
  els.btnClearSaved.addEventListener("click", () => {
    state.saved = [];
    persistSaved();
    renderSaved();
    setStatus("Cleared saved routes.");
  });

  els.routesList.addEventListener("click", (e) => {
    const card = e.target.closest(".routeCard");
    if (!card) return;
    selectRoute(Number(card.dataset.idx));
  });
  els.routesList.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    const card = e.target.closest(".routeCard");
    if (!card) return;
    e.preventDefault();
    selectRoute(Number(card.dataset.idx));
  });

  els.savedList.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-action]");
    if (!btn) return;
    const id = btn.dataset.id;
    if (btn.dataset.action === "load") loadSavedOnMap(id);
    if (btn.dataset.action === "delete") deleteSaved(id);
  });

  const refreshFuel = debounce(() => {
    if (!state.lastRoutesPayload) return;
    renderRoutes(state.lastRoutesPayload);
    setStatus("Updated fuel estimates.");
  }, 250);
  els.vehicleTypeInput.addEventListener("change", () => {
    const cfg = getVehicleCfg();
    if (cfg.usesFuel) {
      els.efficiencyInput.value = String(cfg.lPer100km ?? VEHICLE_CONFIG.car.lPer100km);
    }
    updateFuelFieldsUI();
    refreshFuel();
  });
  els.efficiencyInput.addEventListener("input", refreshFuel);
  els.fuelPriceInput.addEventListener("input", refreshFuel);

  if (!toNumberOrNull(els.efficiencyInput.value)) {
    els.efficiencyInput.value = String(VEHICLE_CONFIG.car.lPer100km);
  }
  updateFuelFieldsUI();
  setStatus("Ready.");
}

init();

