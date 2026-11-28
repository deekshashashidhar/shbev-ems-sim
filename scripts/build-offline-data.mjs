// Builds src/data/offlineData.json: the weather and trip-schedule datasets the app needs when no
// Supabase project is configured (forks, fresh clones, CI). Run: npm run data:offline
//
// - Weather: NASA POWER hourly 2024 for both sites, taken verbatim from the research export
//   research_artifacts/simulation_results/inputs_weather_hourly_2024.csv (itself exported from
//   public.weather_observations).
// - Schedules: regenerated with a line-for-line port of the deterministic md5 generator in
//   supabase/migrations/20261013162000_synthetic_trip_schedules.sql. The delivery schedule is
//   checked row-for-row against the research export, so a drift in the port fails the build.
// - Dataset metadata: copied from the ingestion / schedule migrations.
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const root = new URL('../', import.meta.url);
const read = (p) => readFileSync(new URL(p, root), 'utf8');
const csv = (p) => read(p).split(/\r?\n/).filter((l) => l && !l.startsWith('#')).map((l) => l.split(','));
const sha = (v) => createHash('sha256').update(JSON.stringify(v)).digest('hex');

// ------------------------------------------------------------------ weather
const [whead, ...wrows] = csv('research_artifacts/simulation_results/inputs_weather_hourly_2024.csv');
const col = (n) => whead.indexOf(n);
const weather = {};
for (const r of wrows) {
  const id = r[col('dataset_id')];
  const w = (weather[id] ??= { start: r[col('ts_local_hour_beginning')], ghiWm2: [], tempC: [], windMs: [], qc: [] });
  const expected = new Date(Date.parse(`${w.start}Z`) + w.ghiWm2.length * 3600e3).toISOString().slice(0, 19);
  if (r[col('ts_local_hour_beginning')] !== expected) throw new Error(`${id}: non-contiguous hour ${r[col('ts_local_hour_beginning')]} (expected ${expected})`);
  const num = (s) => (s === '' ? null : Number(s));
  w.ghiWm2.push(num(r[col('ghi_wm2')]));
  w.tempC.push(num(r[col('temp_c')]));
  w.windMs.push(num(r[col('wind_ms')]));
  w.qc.push(Number(r[col('qc_flags')]));
}
for (const [id, w] of Object.entries(weather)) {
  if (w.ghiWm2.length !== 8784) throw new Error(`${id}: ${w.ghiWm2.length} hours, expected 8784`);
}

// ------------------------------------------------------------------ schedules (port of the SQL generator)
const u01 = (k) => parseInt(createHash('md5').update(k).digest('hex').slice(0, 8), 16) / 4294967296;
const days = [];
for (let t = Date.UTC(2024, 0, 1); t <= Date.UTC(2024, 11, 31); t += 86400e3) {
  const d = new Date(t);
  days.push({ day: d.toISOString().slice(0, 10), dow: d.getUTCDay() === 0 ? 7 : d.getUTCDay() }); // ISO: Mon=1 … Sun=7
}
const hhmm = (base, mins) => {
  const m = base + mins;
  return `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}:00`;
};
const schedules = { sched_commuter_2024: [], sched_taxi_2024: [], sched_delivery_3w_2024: [] };
for (const { day, dow } of days) {
  if (dow <= 5) {
    for (const k of [0, 1]) {
      const st = hhmm(k === 0 ? 450 : 1050, Math.floor(u01(`c|${day}|${k}|t`) * (k === 0 ? 60 : 90)));
      schedules.sched_commuter_2024.push([day, k, st, u01(`c|${day}|${k}|cyc`) < 0.6 ? 'epa_udds' : 'epa_hwfet']);
    }
  } else if (u01(`c|${day}|w|p`) < 0.5) {
    schedules.sched_commuter_2024.push([day, 0, hhmm(600, Math.floor(u01(`c|${day}|w|t`) * 240)), 'epa_udds']);
  }
  const tn = 6 + Math.floor(u01(`t|${day}|n`) * 5);
  for (let k = 0; k < tn; k++) {
    const c = u01(`t|${day}|${k}|cyc`);
    schedules.sched_taxi_2024.push([day, k, hhmm(420, Math.floor((k * 900) / tn) + Math.floor(u01(`t|${day}|${k}|t`) * 30)),
      c < 0.5 ? 'epa_udds' : c < 0.8 ? 'wltc_class3b' : 'epa_hwfet']);
  }
  if (dow <= 6) {
    const dn = 8 + Math.floor(u01(`d|${day}|n`) * 5);
    for (let k = 0; k < dn; k++) {
      schedules.sched_delivery_3w_2024.push([day, k, hhmm(480, Math.floor((k * 660) / dn) + Math.floor(u01(`d|${day}|${k}|t`) * 15)), 'wltc_class1']);
    }
  }
}
for (const rows of Object.values(schedules)) rows.sort((a, b) => a[0].localeCompare(b[0]) || a[1] - b[1]);

const [, ...drows] = csv('research_artifacts/simulation_results/inputs_trip_schedule_delivery_3w_2024.csv');
const gen = schedules.sched_delivery_3w_2024;
if (drows.length !== gen.length) throw new Error(`delivery schedule: ${gen.length} generated vs ${drows.length} exported`);
drows.forEach((r, i) => {
  if (r[2] !== gen[i][0] || r[3] !== gen[i][2] || r[4] !== gen[i][3]) throw new Error(`delivery schedule row ${i}: ${gen[i]} vs ${r}`);
});
const total = Object.values(schedules).reduce((a, r) => a + r.length, 0);
if (total !== 6547) throw new Error(`schedules: ${total} rows, expected 6547 (README)`);

// ------------------------------------------------------------------ metadata (from the migrations)
const NASA = {
  provenance: 'observed_derived',
  publisher: 'NASA Langley Research Center — POWER Project (sources: CERES SYN1deg satellite, MERRA-2 reanalysis)',
  source_url: 'https://power.larc.nasa.gov/api/temporal/hourly/point',
  license: 'NASA POWER data are freely available; cite the POWER Project (see power.larc.nasa.gov/docs/referencing)',
  retrieved_on: '2026-10-13', source_sha256: null, temporal_coverage: '2024-01-01 to 2024-12-31 (LST)', time_resolution: '1 h',
  units: { ghi_wm2: 'W/m² (hourly mean; API unit Wh/m² per hour)', temp_c: '°C', wind_ms: 'm/s' },
  preprocessing: 'API values keyed YYYYMMDDHH in local solar time, hour-beginning. Fill value −999 → NULL with qc bit (1 GHI, 2 T, 4 wind). Values outside physical bounds → NULL with qc bit 8. No gap filling or interpolation.',
};
const bundledNote = (src) => ({ bundled: true, bundled_source: src });
const SCHED = {
  provenance: 'synthetic', publisher: 'Generated by this project (deterministic md5-hash generator)', source_url: null,
  license: 'CC-BY-4.0 (project output)', retrieved_on: '2026-10-13', source_sha256: null, spatial_coverage: 'Not location-specific',
  temporal_coverage: '2024-01-01 to 2024-12-31', time_resolution: 'per trip', units: { start_local: 'local solar time' },
  preprocessing: 'private.u01(key) maps md5(key) to [0,1). Keys: profile|date|trip|field. No randomness outside the hash.',
};
const datasets = [
  { id: 'nasa_power_hyderabad_2024', kind: 'weather', name: 'NASA POWER hourly — Hyderabad, 2024', ...NASA,
    description: 'Hourly all-sky surface shortwave downward irradiance (GHI), 2 m air temperature and 10 m wind speed for Hyderabad, Telangana (authors\' institution region).',
    spatial_coverage: 'Point 17.3850° N, 78.4867° E (native grid cell ~0.5°×0.625° MERRA-2 / 1° CERES)',
    metadata: { latitude: 17.385, longitude: 78.4867, caveat: 'Satellite- and reanalysis-derived gridded estimates, not ground-station measurements.' } },
  { id: 'nasa_power_dubai_2024', kind: 'weather', name: 'NASA POWER hourly — Dubai, 2024', ...NASA,
    description: 'Hourly all-sky surface shortwave downward irradiance (GHI), 2 m air temperature and 10 m wind speed for Dubai (BITS Pilani Dubai Campus region).',
    spatial_coverage: 'Point 25.1310° N, 55.4200° E (native grid cell ~0.5°×0.625° MERRA-2 / 1° CERES)',
    metadata: { latitude: 25.131, longitude: 55.42, caveat: 'Satellite- and reanalysis-derived gridded estimates, not ground-station measurements.' } },
  { id: 'sched_commuter_2024', kind: 'schedule', name: 'Synthetic schedule — private commuter', ...SCHED,
    description: 'Weekdays: outbound trip 07:30–08:30 and return 17:30–19:00; weekends: one daytime trip with probability 0.5. Cycle per trip: UDDS (60 %) or HWFET (40 %).',
    metadata: { generator: 'private.u01', intended_preset: 'car_illustrative', assumption: 'Commute timing and cycle mix are illustrative, not survey data.' } },
  { id: 'sched_taxi_2024', kind: 'schedule', name: 'Synthetic schedule — urban taxi', ...SCHED,
    description: 'Daily 6–10 trips spread evenly from 07:00 to 22:00 with up to 30 min jitter. Cycle mix: UDDS 50 %, WLTC Class 3b 30 %, HWFET 20 %.',
    metadata: { generator: 'private.u01', intended_preset: 'car_illustrative', assumption: 'Fleet utilisation pattern is illustrative, not operator data.' } },
  { id: 'sched_delivery_3w_2024', kind: 'schedule', name: 'Synthetic schedule — last-mile delivery three-wheeler', ...SCHED,
    description: 'Monday–Saturday: 8–12 WLTC Class 1 trips spread evenly from 08:00 to 19:00 with up to 15 min jitter. Sundays off.',
    metadata: { generator: 'private.u01', intended_preset: 'pilot_3w', assumption: 'Fleet/taxi/logistics use is the paper\'s target market (§XI-A); the specific pattern is illustrative.' } },
];
for (const d of datasets) {
  const payload = d.kind === 'weather' ? weather[d.id] : schedules[d.id];
  if (!payload) throw new Error(`no data for ${d.id}`);
  Object.assign(d.metadata, bundledNote(d.kind === 'weather'
    ? 'research_artifacts/simulation_results/inputs_weather_hourly_2024.csv'
    : 'scripts/build-offline-data.mjs (port of the SQL generator)'), { bundled_sha256: sha(payload) });
}

writeFileSync(new URL('src/data/offlineData.json', root), JSON.stringify({ datasets, weather, schedules }) + '\n');
console.log(`weather: ${Object.keys(weather).join(', ')} (8784 h each); schedules: ${Object.entries(schedules).map(([k, v]) => `${k} ${v.length}`).join(', ')}`);
console.log('delivery schedule matches the research export row-for-row');
