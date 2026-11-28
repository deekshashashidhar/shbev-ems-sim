# SHBEV Energy Lab

A research simulation of the solar–hydrogen–battery hybrid vehicle energy-management system described in:

> Sharma, Agarwal, Goyal, Sai, Mahakul, Shashidhar, Pandab (2026). *Design and Optimization of an AI-Based Solar–Hydrogen–Battery Hybrid Electric Vehicle Energy Management System.* Zenodo preprint. [doi:10.5281/zenodo.21597354](https://doi.org/10.5281/zenodo.21597354)

## System boundary

The paper describes a **vehicle**: rooftop PV (MPPT), a PEM fuel cell fed from compressed hydrogen, and a Li-ion buffer on a common DC bus, dispatched by a speed-threshold EMS. Hydrogen is stored and refuelled; **there is no electrolyser**, so onboard hydrogen production and solar-to-hydrogen efficiency are outside the boundary.

## Run it

```bash
npm install
npm run dev        # http://localhost:5173
npm test           # 60 automated tests (incl. raw-data SHA-256 provenance)
npm run data:build # rebuild src/data/driveCycles.json from data/raw
npm run data:offline # rebuild src/data/offlineData.json (offline weather + schedules)
npm run data:reference-sql -- 20261013163000   # regenerate the reference-data migration from src/model
npm run build
```

`.env.local` holds the public client configuration (`VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`); see `.env.example`. The service-role key is never used. To save runs and scenarios, enable **Authentication → Sign In / Providers → Allow anonymous sign-ins** on the Supabase project; without it, every simulation still runs but is not stored.

Requires Node.js ≥ 20.19 (`.nvmrc` pins 22). CI (`.github/workflows/ci.yml`) runs the type check, tests and build on Linux and Windows, and fails if a generated data file is out of date.

### Offline mode (no Supabase configured)

Without `.env.local`, the app runs entirely on bundled data and the sidebar shows **Offline: bundled data**. `src/data/offlineData.json` is lazy-loaded only in this mode and is built by `scripts/build-offline-data.mjs`:
- NASA POWER hourly 2024 (both sites) is taken verbatim from `research_artifacts/simulation_results/inputs_weather_hourly_2024.csv`.
- The three synthetic schedules are regenerated with a port of the SQL md5 generator. The delivery schedule is checked row-for-row against the research export, and the total is 6,547 rows, as in the database.

`tests/offline.test.ts` checks that research scenario S4 reproduces every stored metric from the bundled data. It also checks that the monthly solar summary matches the database's `weather_monthly` output. Runs on bundled data record the weather version as `bundled:<sha256>`, so they are never confused with database runs on reproduction.

## Layout

| Path | Role |
|---|---|
| `src/model/` | Pure TypeScript simulation engine: no UI or network code |
| `src/model/engine.ts` | Eq. 1 bus allocation, Eq. 2 SOC, Eq. 3 hydrogen, rule-based EMS, energy ledger |
| `src/model/trip.ts`, `duty.ts` | 1 Hz drive-cycle runs; multi-day runs on hourly weather |
| `src/model/dp.ts` | Experimental dynamic-programming optimum of Eq. 4 |
| `src/model/forecast.ts` | Experimental day-ahead GHI ridge forecaster with baselines |
| `src/model/metrics.ts`, `equations.ts`, `parameters.ts` | Metric definitions and boundaries, equation registry, parameter provenance |
| `src/lib/` | Supabase data access, persistence and run lifecycle, Web Worker client, reproduction |
| `src/views/`, `src/components/` | React UI |
| `supabase/migrations/` | Schema, ingestion, synthetic data, reference data (all applied) |
| `scripts/` | Dataset build and reference-SQL generator (keeps DB in sync with the engine) |
| `data/raw/` | Drive-cycle source files exactly as downloaded, with SHA-256 recorded |

## Paper vs implementation

| Element | Origin |
|---|---|
| Eq. 1 power balance, Eq. 2 SOC, Eq. 3 H₂ = P_FC/(η_FC·LHV), Eq. 4 J = αE+βH+γC+δD | Paper §VI |
| Speed-based switching, 40 km/h baseline | Paper §VII-B |
| Pilot: 5 kW PEM stack, 0.7 kg H₂, 3 × 405 Wp PV | Paper §IX-B |
| Road-load model, NOCT PV temperature model | Standard methods (extensions) |
| Operational definitions of E, C, D; recovery fail-safe; ramp limit | Implementation assumptions, configurable |
| DP optimum, GHI forecaster | Experimental extensions, labelled in the UI |
| DRL / neural prediction / MPC / adaptive thresholds | **Not implemented** — the paper does not specify them |

The paper's Eq. 1 treats `P_battery` as a source (positive = discharge), but Eq. 2 adds it to SOC. The engine keeps the Eq. 1 sign convention and applies charge and discharge efficiencies. With both efficiencies set to 1 it reduces exactly to Eq. 2 (tested).

## Data (29,664 stored records)

| Dataset | Class | Rows | Source |
|---|---|---|---|
| NASA POWER hourly 2024, Hyderabad and Dubai (GHI, T2M, WS10M) | observed, satellite/reanalysis-derived | 17,568 | power.larc.nasa.gov, ingested in-database by migration |
| WLTC Class 1 and 3b | regulatory standard | 3,413 | UNECE GTR 15 via EC JRC `wltp` @ `18650f3`, SHA-256 verified |
| EPA UDDS and HWFET | regulatory standard | 2,136 | epa.gov, SHA-256 verified |
| Commuter, taxi and delivery trip schedules | **synthetic** (deterministic md5 generator) | 6,547 | `20261013162000_synthetic_trip_schedules.sql` |

Simulation outputs (metrics, 1 s or 1 h series) are written per run to `run_metrics` and `run_series` and are owner-private.

QC applied at ingestion:
- NASA fill values (−999) are set to NULL and flagged.
- Values outside physical bounds are set to NULL and flagged.
- No interpolation or gap-filling is applied. 2024 has 0 missing hours at both sites.
- Drive-cycle distances match their published references (WLTC 3b: 23.266 km).

## Supabase

Project `shbev-ems-sim` (`btzbmzjevcasyexmuzny`, ap-south-1). The migrations below are all applied, in order:

1. `core_schema`: tables `model_versions`, `datasets`, `drive_cycle_points`, `weather_observations`, `trip_schedule`, `parameter_definitions`, `vehicle_presets`, `metric_definitions`, `scenarios`, `simulation_runs`, `run_metrics` and `run_series`. Also covers RLS, the immutable-run trigger and the `weather_window` RPC.
2. `ingest_public_datasets`: in-database HTTP download, checksum verification and parsing.
3. `synthetic_trip_schedules`
4. `reference_data`: generated from `src/model`
5. `reference_standard_provenance` and `relabel_drive_cycles`
6. `forecast_metric_definitions`

RLS rules:
- Reference tables are readable by anyone and writable only through migrations.
- Scenarios and runs are owner-scoped.
- A run is inserted as `running`. After it finishes, its configuration is immutable.

These rules were verified with two simulated users inside a rolled-back transaction. The security advisor reports no issues.

## Reproducibility

Each run stores its full configuration, the model version (`shbev-ems@0.1.0`) and a SHA-256 input hash over the configuration, model version and dataset checksums. **Runs → Reproduce** re-executes the stored configuration on freshly fetched data and compares every stored metric and the hash. The engine is deterministic, and that is tested.

## Limitations

See *Data and methods → Known limitations* in the app. In short:
- Most vehicle parameters are assumptions.
- η_FC is constant.
- The battery is an energy-bucket model.
- Thermal and safety systems are not modelled.
- Weather is gridded satellite/reanalysis data.
- Schedules are synthetic.
- No well-to-wheel emissions are reported.
- **Nothing here is experimental validation.**

## Stage 3 additions

Sections: Overview · Simulation lab (trip / duty) · System view (schematic replay of computed state) · Analytics · AI and optimisation (strategies + DP, sensitivity and uncertainty, forecasting) · Datasets (server-side filtered explorer, CSV export) · Experiments (history, reproduce, compare, CSV/JSON export, printable report) · Methods.

- **Validation** (`src/model/validation.ts`): every trip/duty/DP run is checked for bus energy conservation, Eq. 1 step residual, battery cell balance, Eq. 3 consistency, H₂ inventory balance and bounds, SOC/power/PV bounds; unmet demand and ramp overrides are advisories. These are verification checks, not comparison with measured vehicle data (none available).
- **Sensitivity/uncertainty** (`src/model/uncertainty.ts`): one-at-a-time tornado; seeded Monte Carlo over *assumed* triangular distributions (labelled as sensitivity to assumptions); empirical day-to-day variability from simulating all 366 observed 2024 days.
- **Audit**: each run stores ID, config, dataset versions (incl. `data_access_pipeline`), model version, resolution, horizon, seed, timestamps, status, metrics, validation, assumptions and energy ledger — in the browser always, and in Supabase (`simulation_runs` audit columns, migration `20261013170000`) when anonymous sign-in is enabled.
- Reproduce re-executes the saved configuration through the same code path and compares the hash and every metric.
