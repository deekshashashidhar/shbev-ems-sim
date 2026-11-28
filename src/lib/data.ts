import bundled from '../data/driveCycles.json';
import type { DriveCycle, ScheduledTrip, WeatherWindow } from '../model/types';
import { supabase } from './supabase';
import { offlineCount, offlineDatasets, offlineRows, offlineSchedule, offlineWeather, offlineWeatherMonthly } from './offline';

export interface DatasetMeta {
  id: string;
  kind: 'drive_cycle' | 'weather' | 'schedule';
  name: string;
  description: string;
  provenance: 'observed' | 'observed_derived' | 'synthetic' | 'derived' | 'simulated' | 'reference_standard';
  publisher: string;
  source_url: string | null;
  license: string | null;
  retrieved_on: string | null;
  source_sha256: string | null;
  spatial_coverage: string | null;
  temporal_coverage: string | null;
  time_resolution: string;
  units: Record<string, string>;
  preprocessing: string;
  metadata: Record<string, unknown>;
}

interface BundledCycle {
  key: string; name: string; description: string; url: string; publisher: string; license: string;
  sha256: string; retrievedOn: string; sampleIntervalS: number; provenance: string; speedKmh: number[];
}
const BUNDLED = bundled as BundledCycle[];

export const BUNDLED_CYCLES: DriveCycle[] = BUNDLED.map((c) => ({
  key: c.key, name: c.name, speedKmh: c.speedKmh, sampleIntervalS: c.sampleIntervalS,
}));

export const CYCLE_SHA256: Record<string, string> = Object.fromEntries(BUNDLED.map((c) => [c.key, c.sha256]));

function need() {
  if (!supabase) throw new Error('Database not configured — set VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY.');
  return supabase;
}

/** Drive-cycle dataset metadata from the bundled, checksummed copy (offline mode). */
const BUNDLED_CYCLE_META: DatasetMeta[] = BUNDLED.map((c) => ({
  id: c.key, kind: 'drive_cycle', name: c.name, description: c.description, provenance: 'reference_standard',
  publisher: c.publisher, source_url: c.url, license: c.license, retrieved_on: c.retrievedOn, source_sha256: c.sha256,
  spatial_coverage: 'Regulatory test cycle (not location-specific)', temporal_coverage: `${c.speedKmh.length - 1} s`,
  time_resolution: `${c.sampleIntervalS} s`, units: { speed_kmh: 'km/h', t_s: 's' },
  preprocessing: 'Bundled copy built by scripts/build-datasets.mjs from data/raw (SHA-256 verified).',
  metadata: { bundled: true },
}));

export async function fetchDatasets(): Promise<DatasetMeta[]> {
  if (!supabase) return [...BUNDLED_CYCLE_META, ...(await offlineDatasets())];
  const { data, error } = await need().from('datasets').select('*').order('kind').order('id');
  if (error) throw new Error(`Could not load datasets: ${error.message}`);
  return data as DatasetMeta[];
}

export async function fetchDatasetCounts(): Promise<Record<string, number>> {
  if (!supabase) {
    const out: Record<string, number> = {};
    for (const d of await fetchDatasets()) out[d.id] = (await offlineCount(d)) ?? BUNDLED.find((c) => c.key === d.id)?.speedKmh.length ?? 0;
    return out;
  }
  const db = need();
  const table = { drive_cycle: 'drive_cycle_points', weather: 'weather_observations', schedule: 'trip_schedule' } as const;
  const ds = await fetchDatasets();
  const out: Record<string, number> = {};
  await Promise.all(ds.map(async (d) => {
    const { count, error } = await db.from(table[d.kind]).select('*', { count: 'exact', head: true }).eq('dataset_id', d.id);
    if (error) throw new Error(error.message);
    out[d.id] = count ?? 0;
  }));
  return out;
}

/**
 * Loads a drive cycle from the database (paged — PostgREST caps responses at 1000 rows) and checks
 * it against the bundled copy of the same checksummed source. Falls back to the bundled copy offline.
 */
export async function fetchCycle(key: string): Promise<{ cycle: DriveCycle; source: 'database' | 'bundled' }> {
  const local = BUNDLED_CYCLES.find((c) => c.key === key);
  if (!supabase) {
    if (!local) throw new Error(`Unknown cycle ${key}`);
    return { cycle: local, source: 'bundled' };
  }
  const speeds: number[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from('drive_cycle_points').select('t_s,speed_kmh')
      .eq('dataset_id', key).order('t_s').range(from, from + 999);
    if (error) {
      if (local) return { cycle: local, source: 'bundled' };
      throw new Error(`Could not load cycle ${key}: ${error.message}`);
    }
    for (const r of data as { t_s: number; speed_kmh: number }[]) speeds[r.t_s] = r.speed_kmh;
    if (data.length < 1000) break;
  }
  if (!speeds.length) {
    if (local) return { cycle: local, source: 'bundled' };
    throw new Error(`Cycle ${key} has no rows`);
  }
  if (local && local.speedKmh.length !== speeds.length) {
    throw new Error(`Cycle ${key}: database (${speeds.length}) and bundled (${local.speedKmh.length}) sample counts differ`);
  }
  return { cycle: { key, name: local?.name ?? key, speedKmh: speeds, sampleIntervalS: 1 }, source: 'database' };
}

const addDays = (iso: string, d: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + d * 86400e3).toISOString().slice(0, 10);

/** Hourly weather window via a server-side filtered RPC (one round trip, parallel arrays). */
export async function fetchWeather(datasetId: string, startDate: string, days: number): Promise<WeatherWindow & { windMs: (number | null)[] }> {
  if (!supabase) {
    const w = await offlineWeather(datasetId, `${startDate}T00:00:00`, `${addDays(startDate, days)}T00:00:00`);
    if (!w.tsLocal.length) throw new Error(`No weather rows for ${datasetId} from ${startDate}`);
    return w;
  }
  const { data, error } = await need().rpc('weather_window', {
    p_dataset: datasetId, p_from: `${startDate}T00:00:00`, p_to: `${addDays(startDate, days)}T00:00:00`,
  });
  if (error) throw new Error(`Could not load weather: ${error.message}`);
  const row = (data as { ts_local: string[] | null; ghi_wm2: (number | null)[]; temp_c: (number | null)[]; wind_ms: (number | null)[] }[])[0];
  if (!row?.ts_local?.length) throw new Error(`No weather rows for ${datasetId} from ${startDate}`);
  return { tsLocal: row.ts_local, ghiWm2: row.ghi_wm2, tempC: row.temp_c, windMs: row.wind_ms };
}

/** All scheduled trips in the window. Paged: PostgREST returns at most 1000 rows per request. */
export async function fetchSchedule(datasetId: string, startDate: string, days: number): Promise<ScheduledTrip[]> {
  if (!supabase) return offlineSchedule(datasetId, startDate, addDays(startDate, days));
  const out: ScheduledTrip[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await need().from('trip_schedule').select('trip_date,start_local,cycle_id')
      .eq('dataset_id', datasetId).gte('trip_date', startDate).lt('trip_date', addDays(startDate, days))
      .order('trip_date').order('trip_seq').range(from, from + 999);
    if (error) throw new Error(`Could not load schedule: ${error.message}`);
    const rows = data as { trip_date: string; start_local: string; cycle_id: string }[];
    out.push(...rows.map((r) => ({ date: r.trip_date, startLocal: r.start_local, cycleKey: r.cycle_id })));
    if (rows.length < 1000) return out;
  }
}

export function weatherChecksum(meta: DatasetMeta | undefined): string | null {
  const v = meta?.metadata?.['response_sha256'];
  if (typeof v === 'string') return v;
  // Offline copy: tagged so a run on bundled data never claims the database's response checksum.
  const b = meta?.metadata?.['bundled_sha256'];
  return typeof b === 'string' ? `bundled:${b}` : null;
}

// ---------------------------------------------------------------- dataset explorer (server-side filtered, paginated)

export interface PageQuery {
  datasetId: string;
  kind: DatasetMeta['kind'];
  from?: string;
  to?: string;
  qc?: 'all' | 'clean' | 'flagged';
  cycleId?: string;
  descending?: boolean;
  page: number;
  pageSize: number;
}

export interface PageResult { rows: Record<string, unknown>[]; count: number }

function baseQuery(q: Omit<PageQuery, 'page' | 'pageSize'>, count: boolean) {
  const db = need();
  const opts = count ? { count: 'exact' as const } : undefined;
  if (q.kind === 'weather') {
    let x = db.from('weather_observations').select('ts_local,ghi_wm2,temp_c,wind_ms,qc_flags', opts).eq('dataset_id', q.datasetId);
    if (q.from) x = x.gte('ts_local', q.from);
    if (q.to) x = x.lte('ts_local', q.to);
    if (q.qc === 'clean') x = x.eq('qc_flags', 0);
    if (q.qc === 'flagged') x = x.neq('qc_flags', 0);
    return x.order('ts_local', { ascending: !q.descending });
  }
  if (q.kind === 'drive_cycle') {
    let x = db.from('drive_cycle_points').select('t_s,speed_kmh', opts).eq('dataset_id', q.datasetId);
    if (q.from) x = x.gte('t_s', Number(q.from));
    if (q.to) x = x.lte('t_s', Number(q.to));
    return x.order('t_s', { ascending: !q.descending });
  }
  let x = db.from('trip_schedule').select('trip_date,trip_seq,start_local,cycle_id', opts).eq('dataset_id', q.datasetId);
  if (q.from) x = x.gte('trip_date', q.from);
  if (q.to) x = x.lte('trip_date', q.to);
  if (q.cycleId) x = x.eq('cycle_id', q.cycleId);
  return x.order('trip_date', { ascending: !q.descending }).order('trip_seq', { ascending: !q.descending });
}

const offlineQuery = (q: Omit<PageQuery, 'page' | 'pageSize'>) =>
  offlineRows(q, q.kind === 'drive_cycle' ? BUNDLED.find((c) => c.key === q.datasetId)?.speedKmh : undefined);

export async function queryPage(q: PageQuery): Promise<PageResult> {
  if (!supabase) {
    const all = await offlineQuery(q);
    return { rows: all.slice(q.page * q.pageSize, (q.page + 1) * q.pageSize), count: all.length };
  }
  const start = q.page * q.pageSize;
  const { data, error, count } = await baseQuery(q, true).range(start, start + q.pageSize - 1);
  if (error) throw new Error(`Query failed: ${error.message}`);
  return { rows: data as Record<string, unknown>[], count: count ?? 0 };
}

/** Fetches all rows matching the filter, in 1000-row pages, up to `cap`. */
export async function queryAll(q: Omit<PageQuery, 'page' | 'pageSize'>, cap = 20000): Promise<{ rows: Record<string, unknown>[]; truncated: boolean }> {
  if (!supabase) {
    const all = await offlineQuery(q);
    return { rows: all.slice(0, cap), truncated: all.length > cap };
  }
  const rows: Record<string, unknown>[] = [];
  for (let from = 0; from < cap; from += 1000) {
    const { data, error } = await baseQuery(q, false).range(from, Math.min(cap, from + 1000) - 1);
    if (error) throw new Error(`Export failed: ${error.message}`);
    rows.push(...(data as Record<string, unknown>[]));
    if (data.length < 1000) return { rows, truncated: false };
  }
  return { rows, truncated: true };
}

export async function fetchWeatherMonthly(datasetId: string) {
  if (!supabase) return offlineWeatherMonthly(datasetId);
  const { data, error } = await need().rpc('weather_monthly', { p_dataset: datasetId });
  if (error) throw new Error(`Could not load monthly summary: ${error.message}`);
  return data as { month: number; days: number; mean_daily_kwh_m2: number; mean_temp_c: number; max_ghi_wm2: number; max_temp_c: number; missing_hours: number }[];
}

export function decodeQc(flags: number): string {
  if (!flags) return 'ok';
  const parts: string[] = [];
  if (flags & 1) parts.push('GHI missing');
  if (flags & 2) parts.push('temperature missing');
  if (flags & 4) parts.push('wind missing');
  if (flags & 8) parts.push('out of physical bounds');
  return parts.join(', ');
}
