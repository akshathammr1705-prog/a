## Smart Route Optimizer (Leaflet + OSRM)

This project uses a fully free stack:

- **Map UI**: Leaflet
- **Map tiles**: OpenStreetMap
- **Routing**: OSRM demo server (with alternatives)
- **Geocoding**: Nominatim (OpenStreetMap)

No API key is required.

Core features included:

- Multiple route options + optional stops
- Most fuel-efficient route highlighted in green
- Vehicle-based fuel estimation (`car`, `bike`, `truck`) with editable efficiency
- Save route to browser (localStorage)
- Export selected route as GeoJSON + summary JSON

## 1) Environment setup (`.env`)

Create a `.env` file in the project root:

```env
PORT=5173
```

## 2) Run locally

```bash
npm install
npm run dev
```

Open: `http://localhost:5173`

## 3) Deploy online

This app is deployable on any Node.js host (Render, Railway, VPS, etc.):

1. Deploy the repo/project.
2. Set environment variables in hosting dashboard:
   - `PORT` (or let host inject it)
3. Start command: `npm start`

