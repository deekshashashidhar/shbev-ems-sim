// Offline mode (no Supabase configured): the bundled data must reproduce the database exactly.
// Reference values are the research exports in research_artifacts/simulation_results, which were
// produced from the database by scripts/research-artifacts.mjs.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BUNDLED_CYCLES, fetchDatasetCounts, fetchDatasets, fetchSchedule, fetchWeather, fetchWeatherMonthly, queryPage, weatherChecksum } from '../src/lib/data';
import { supabaseConfigured } from '../src/lib/supabase';
import { simulateDuty } from '../src/model/duty';
import { checkDutyRun } from '../src/model/validation';
import { preset } from './helpers';

const results = (f: string) => readFileSync(new URL(`../research_artifacts/simulation_results/${f}`, import.meta.url), 'utf8')
  .split(/\r?\n/).filter((l) => l && !l.startsWith('#')).slice(1).map((l) => l.split(','));

const relClose = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(b));

describe('offline data source', () => {
  it('is what the app uses when no database is configured', () => {
    expect(supabaseConfigured).toBe(false);
  });

  it('lists every dataset with the row counts stated in the README (29,664 records)', async () => {
    const ds = await fetchDatasets();
    expect(ds.map((d) => d.id).sort()).toEqual([
      'epa_hwfet', 'epa_udds', 'nasa_power_dubai_2024', 'nasa_power_hyderabad_2024',
      'sched_commuter_2024', 'sched_delivery_3w_2024', 'sched_taxi_2024', 'wltc_class1', 'wltc_class3b',
    ]);
    const counts = await fetchDatasetCounts();
    expect(Object.values(counts).reduce((a, b) => a + b, 0)).toBe(29664);
  });

  it('weather_monthly computed in the browser equals the database export', async () => {
    const ref = results('inputs_weather_monthly_2024.csv');
    for (const id of ['nasa_power_hyderabad_2024', 'nasa_power_dubai_2024']) {
      const mine = await fetchWeatherMonthly(id);
      const rows = ref.filter((r) => r[0] === id);
      expect(mine).toHaveLength(12);
      rows.forEach((r, i) => {
        const m = mine[i]!;
        expect([m.month, m.days, m.missing_hours]).toEqual([Number(r[2]), Number(r[3]), Number(r[8])]);
        // The database stores and sums `real` (float32), so agreement is to ~1e-6.
        expect(m.mean_daily_kwh_m2).toBeCloseTo(Number(r[4]), 5);
        expect(m.mean_temp_c).toBeCloseTo(Number(r[5]), 4);
        expect(m.max_ghi_wm2).toBeCloseTo(Number(r[6]), 4);
      });
    }
  });

  it('a run on bundled data is tagged as such, not with the database response checksum', async () => {
    const meta = (await fetchDatasets()).find((d) => d.id === 'nasa_power_hyderabad_2024');
    expect(weatherChecksum(meta)).toMatch(/^bundled:[0-9a-f]{64}$/);
  });

  it('reproduces every stored metric of research scenario S4 (duty week) exactly', async () => {
    const duty = { weatherDatasetId: 'nasa_power_hyderabad_2024', scheduleDatasetId: 'sched_delivery_3w_2024', startDate: '2024-04-01',
      days: 7, irradianceScale: 1, temperatureOffsetC: 0, parkedPvCharging: true, refuelBelowFraction: 0.3 };
    const [weather, trips] = await Promise.all([fetchWeather(duty.weatherDatasetId, duty.startDate, 7), fetchSchedule(duty.scheduleDatasetId, duty.startDate, 7)]);
    expect(weather.tsLocal).toHaveLength(168);
    expect(weather.tsLocal[0]).toBe('2024-04-01T00:00:00');
    const cycles = new Map(BUNDLED_CYCLES.map((c) => [c.key, c]));
    const inputs = preset('pilot_3w');
    const r = simulateDuty(inputs, duty, weather, trips, cycles);
    expect(checkDutyRun(inputs, duty, r).checks.filter((c) => c.severity === 'hard' && !c.pass)).toEqual([]);
    const ref = results('scenario_metrics_long.csv').filter((x) => x[0] === 'S4');
    expect(ref.length).toBeGreaterThan(40);
    for (const [, key, value] of ref) {
      const v = r.metrics[key!];
      expect(v, key).toBeTypeOf('number');
      expect(relClose(v!, Number(value)), `${key}: ${v} vs ${value}`).toBe(true);
    }
  });

  it('dataset explorer pages and filters in memory', async () => {
    const p = await queryPage({ datasetId: 'sched_taxi_2024', kind: 'schedule', from: '2024-03-01', to: '2024-03-31', cycleId: 'wltc_class3b', page: 0, pageSize: 10 });
    expect(p.rows).toHaveLength(10);
    expect(p.count).toBeGreaterThan(10);
    for (const row of p.rows) expect(row).toMatchObject({ cycle_id: 'wltc_class3b' });
    const c = await queryPage({ datasetId: 'wltc_class3b', kind: 'drive_cycle', page: 0, pageSize: 5, descending: true });
    expect(c.count).toBe(1801);
    expect(c.rows[0]).toMatchObject({ t_s: 1800 });
  });
});
