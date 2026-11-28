import { useEffect, useMemo, useState } from 'react';
import { HBars, Legend, StackedBars, TimeChart } from '../components/charts';
import { KeyFigures, Panel, ValidationBadge } from '../components/common';
import { fetchWeatherMonthly } from '../lib/data';
import { supabaseConfigured } from '../lib/supabase';
import { fmt } from '../lib/format';
import { runAndRecord, type DutyValue } from '../lib/runners';
import type { SimulationInputs } from '../model/types';
import { DEFAULT_DUTY, useLab } from '../state';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
let autoRunStarted = false;

type Monthly = Awaited<ReturnType<typeof fetchWeatherMonthly>>;

function SolarResource() {
  const { datasets } = useLab();
  const sites = datasets?.filter((d) => d.kind === 'weather') ?? [];
  const [site, setSite] = useState('nasa_power_hyderabad_2024');
  const [data, setData] = useState<{ s: 'loading' } | { s: 'ok'; m: Monthly } | { s: 'error'; msg: string }>({ s: 'loading' });
  const [hover, setHover] = useState<number | null>(null);
  useEffect(() => {
    let alive = true;
    setData({ s: 'loading' });
    fetchWeatherMonthly(site).then((m) => alive && setData({ s: 'ok', m })).catch((e: Error) => alive && setData({ s: 'error', msg: e.message }));
    return () => { alive = false; };
  }, [site]);
  const m = data.s === 'ok' ? data.m : null;
  const annual = m ? m.reduce((a, x) => a + x.mean_daily_kwh_m2 * x.days, 0) / m.reduce((a, x) => a + x.days, 0) : null;
  return (
    <Panel title="Solar resource" aside={<span className="label-obs">observed input: NASA POWER 2024, satellite/reanalysis</span>}>
      <div className="actions" style={{ marginBottom: 8 }}>
        <div className="seg" role="group" aria-label="Site">
          {(sites.length ? sites : [{ id: site, name: site }]).map((d) => (
            <button key={d.id} aria-pressed={site === d.id} onClick={() => setSite(d.id)}>{d.name.replace('NASA POWER hourly — ', '').replace(', 2024', '')}</button>
          ))}
        </div>
        {annual != null && <span className="muted">Annual mean {fmt(annual, 2)} kWh/m²/day · peak hour {fmt(Math.max(...m!.map((x) => x.max_ghi_wm2)), 0)} W/m² · missing hours {m!.reduce((a, x) => a + x.missing_hours, 0)}</span>}
      </div>
      {data.s === 'loading' && <p className="status-line"><span className="spinner" aria-hidden /> Aggregating 8,784 hourly records{supabaseConfigured ? ' in the database' : ''}…</p>}
      {data.s === 'error' && <div className="banner err">{data.msg}</div>}
      {m && (
        <>
          <StackedBars labels={m.map((x) => MONTHS[x.month - 1]!)} hover={hover} onHover={setHover} yLabel="kWh/m²/d" ariaLabel="Mean daily irradiation by month"
            positive={[{ key: 'h', label: 'Mean daily irradiation', color: 'var(--c-solar)', values: m.map((x) => x.mean_daily_kwh_m2), unit: 'kWh/m²/d', digits: 2 }]} height={170} tickEvery={1} />
          <p className="note">Global horizontal irradiation, monthly mean of daily totals; mean air temperature ranges from {fmt(Math.min(...m.map((x) => x.mean_temp_c)), 1)} to {fmt(Math.max(...m.map((x) => x.mean_temp_c)), 1)} °C. {supabaseConfigured ? <>Computed by the <code>weather_monthly</code> database function.</> : <>Computed in the browser from the bundled copy (same definition as the <code>weather_monthly</code> database function).</>}</p>
        </>
      )}
    </Panel>
  );
}

export function Overview({ goLab }: { goLab: () => void }) {
  const lab = useLab();
  const [state, setState] = useState<{ s: 'idle' | 'loading' | 'error'; msg?: string; progress?: number }>({ s: 'idle' });
  const [hover, setHover] = useState<number | null>(null);
  const cur = lab.current.duty;

  const computeBaseline = async () => {
    setState({ s: 'loading' });
    try {
      const duty = DEFAULT_DUTY[lab.preset.key] ?? DEFAULT_DUTY.pilot_3w!;
      const rec = await runAndRecord<DutyValue>({ kind: 'duty', presetKey: lab.preset.key, inputs: lab.preset.inputs, duty });
      lab.setCurrentDuty({ record: rec.record, result: rec.value });
      setState({ s: 'idle' });
    } catch (e) {
      setState({ s: 'error', msg: e instanceof Error ? e.message : String(e) });
    }
  };
  useEffect(() => {
    if (!cur && !autoRunStarted && lab.datasets) { autoRunStarted = true; void computeBaseline(); }
  }, [cur, lab.datasets]); // runs once per session when no duty run exists

  const daily = useMemo(() => {
    if (!cur) return null;
    const h = cur.result.hourly;
    const days = Math.floor(h.tsLocal.length / 24);
    const sum = (a: Float64Array, d: number) => a.slice(d * 24, d * 24 + 24).reduce((x, y) => x + y, 0);
    return {
      labels: Array.from({ length: days }, (_, d) => h.tsLocal[d * 24]!.slice(0, 10)),
      pv: Array.from({ length: days }, (_, d) => sum(h.pvUsedKwh, d)), fc: Array.from({ length: days }, (_, d) => sum(h.fuelCellKwh, d)),
      dis: Array.from({ length: days }, (_, d) => sum(h.batteryDischargeKwh, d)), unmet: Array.from({ length: days }, (_, d) => sum(h.unmetKwh, d)),
      cur: Array.from({ length: days }, (_, d) => sum(h.pvCurtailedKwh, d)), chg: Array.from({ length: days }, (_, d) => sum(h.batteryChargeKwh, d)),
    };
  }, [cur]);

  const inputs = cur ? (cur.record.config as { inputs: SimulationInputs }).inputs : null;
  const m = cur?.result.metrics;
  const idx = cur ? Float64Array.from(cur.result.hourly.tsLocal, (_, i) => i) : null;

  return (
    <div className="results" style={{ maxWidth: 1180 }}>
      <SolarResource />

      {!cur ? (
        <Panel title="System behaviour" aside={<span className="label-sim">simulated</span>}>
          {state.s === 'loading' && <p className="status-line"><span className="spinner" aria-hidden /> Simulating a baseline week for {lab.preset.name}…</p>}
          {state.s === 'error' && <div className="banner err">Baseline could not be computed: {state.msg} <button className="btn link" onClick={() => void computeBaseline()}>Try again</button></div>}
          {state.s === 'idle' && <p>No duty run yet. <button className="btn link" onClick={() => void computeBaseline()}>Compute the baseline week</button> or <button className="btn link" onClick={goLab}>configure one in the lab</button>.</p>}
        </Panel>
      ) : (
        <>
          <Panel title="System behaviour" aside={<span className="label-sim">simulated · {cur.record.label}</span>}>
            <div className="actions" style={{ marginBottom: 6 }}>
              <ValidationBadge status={cur.record.validation?.status} />
              <span className="muted">Run {cur.record.id.slice(0, 8)} · {cur.result.tripCount} trips · weather 1 h · driving 1 s</span>
              <button className="btn small" onClick={() => void computeBaseline()} disabled={state.s === 'loading'}>Recompute baseline for {lab.preset.name}</button>
              <button className="btn small" onClick={goLab}>Change in lab</button>
            </div>
            <KeyFigures metrics={m!} items={[
              { key: 'pv_system_eff_pct', color: 'var(--c-solar)' }, { key: 'pv_utilization_pct', color: 'var(--c-solar)' },
              { key: 'solar_share_pct', color: 'var(--c-solar)' }, { key: 'fc_capacity_factor_pct', color: 'var(--c-hydrogen)' },
              { key: 'h2_per_100km', color: 'var(--c-hydrogen)' }, { key: 'onboard_to_wheel_eff_pct' }, { key: 'efc', color: 'var(--c-battery)' }, { key: 'unmet_kwh', color: 'var(--c-unmet)' },
            ]} />
          </Panel>

          {daily && (
            <Panel title="Energy generation and demand" aside="simulated kWh per day; below the axis: battery charging and curtailed PV">
              <Legend items={[{ label: 'PV used', color: 'var(--c-solar)' }, { label: 'Fuel cell', color: 'var(--c-hydrogen)' }, { label: 'Battery out / in', color: 'var(--c-battery)' }, { label: 'PV curtailed', color: 'var(--c-curtail)' }, { label: 'Unmet', color: 'var(--c-unmet)' }]} />
              <StackedBars labels={daily.labels} hover={hover} onHover={setHover} yLabel="kWh/d" ariaLabel="Daily energy by source" tickEvery={1}
                positive={[
                  { key: 'pv', label: 'PV used', color: 'var(--c-solar)', values: daily.pv, unit: 'kWh' }, { key: 'fc', label: 'Fuel cell', color: 'var(--c-hydrogen)', values: daily.fc, unit: 'kWh' },
                  { key: 'dis', label: 'Battery out', color: 'var(--c-battery)', values: daily.dis, unit: 'kWh' }, { key: 'un', label: 'Unmet', color: 'var(--c-unmet)', values: daily.unmet, unit: 'kWh' },
                ]}
                negative={[{ key: 'chg', label: 'Battery in', color: 'var(--c-battery)', values: daily.chg, unit: 'kWh' }, { key: 'cur', label: 'Curtailed', color: 'var(--c-curtail)', values: daily.cur, unit: 'kWh' }]} height={200} />
            </Panel>
          )}

          <div className="two">
            <Panel title="Hydrogen inventory" aside="simulated; refuelled, not produced onboard">
              {idx && <TimeChart x={idx} hover={null} onHover={() => undefined} xFormat={(i) => cur.result.hourly.tsLocal[Math.round(i)]?.slice(5, 13).replace('T', ' ') ?? ''}
                yLabel="kg" ariaLabel="Hydrogen in tank" height={150}
                series={[{ key: 'h2', label: 'H₂ in tank', color: 'var(--c-hydrogen)', values: cur.result.hourly.hydrogenEndKg, kind: 'step', digits: 3, unit: 'kg' }]} />}
              <p className="note">Consumed {fmt(m!.h2_consumed_kg, 3)} kg; refuelled {fmt(m!.h2_refuelled_kg, 3)} kg in {fmt(m!.refuels, 0)} event(s). The paper’s vehicle has no electrolyser.</p>
            </Panel>
            <Panel title="Component utilisation" aside="% of available or rated">
              <HBars ariaLabel="Component utilisation" unit="%" digits={1} rows={[
                { label: 'PV utilisation', value: m!.pv_utilization_pct ?? null, color: 'var(--c-solar)' },
                { label: 'FC capacity factor (driving)', value: m!.fc_capacity_factor_pct ?? null, color: 'var(--c-hydrogen)' },
                { label: 'FC on-time (driving)', value: m!.driving_s ? (100 * m!.fc_on_s!) / m!.driving_s : null, color: 'var(--c-hydrogen)' },
                { label: 'Usable SOC window at end', value: inputs ? (100 * (m!.soc_end! / 100 - inputs.battery.socMin)) / (inputs.battery.socMax - inputs.battery.socMin) : null, color: 'var(--c-battery)' },
              ]} />
            </Panel>
          </div>

          {inputs && (
            <Panel title="Equipment status and performance" aside="ratings are inputs; energies and events are simulated">
              <div className="table-wrap"><table className="data">
                <thead><tr><th>Component</th><th>Rating (input)</th><th>Energy over run</th><th>Performance</th><th style={{ textAlign: 'left' }}>Status</th></tr></thead>
                <tbody>
                  <tr><td>PV array + MPPT</td><td>{fmt(inputs.pv.ratedPowerWp / 1000, 3)} kWp</td><td>{fmt(m!.pv_available_kwh, 2)} kWh available</td><td>{fmt(m!.pv_system_eff_pct, 1)} % of incident</td>
                    <td style={{ textAlign: 'left' }}>{m!.pv_curtailed_kwh! > 1e-3 ? `${fmt(m!.pv_curtailed_kwh, 2)} kWh curtailed (battery full)` : 'no curtailment'}</td></tr>
                  <tr><td>PEM fuel cell</td><td>{fmt(inputs.fuelCell.ratedPowerW / 1000, 1)} kW, η {fmt(100 * inputs.fuelCell.efficiency, 0)} %</td><td>{fmt(m!.fc_output_kwh, 2)} kWh out</td><td>{fmt(m!.fc_on_s! / 3600, 1)} h on, {fmt(m!.fc_starts, 0)} starts</td>
                    <td style={{ textAlign: 'left' }}>{m!.ramp_override_s! > 0 ? `ramp limit overridden ${fmt(m!.ramp_override_s, 0)} s` : 'within limits'}</td></tr>
                  <tr><td>H₂ tank</td><td>{fmt(inputs.fuelCell.tankCapacityKg, 2)} kg</td><td>{fmt(m!.h2_consumed_kg, 3)} kg used</td><td>{fmt(m!.h2_per_100km, 3)} kg/100 km</td>
                    <td style={{ textAlign: 'left' }}>ends at {fmt(cur.result.final.hydrogenKg, 3)} kg</td></tr>
                  <tr><td>Li-ion battery</td><td>{fmt(inputs.battery.capacityKwh, 1)} kWh, {Math.round(100 * inputs.battery.socMin)}–{Math.round(100 * inputs.battery.socMax)} %</td><td>{fmt(m!.battery_discharge_kwh, 2)} out / {fmt(m!.battery_charge_kwh, 2)} in</td><td>{fmt(m!.efc, 3)} equivalent cycles</td>
                    <td style={{ textAlign: 'left' }}>SOC {fmt(m!.soc_min, 1)}–{fmt(m!.soc_end, 1)} % (min / end)</td></tr>
                  <tr><td>Drivetrain</td><td>η {fmt(100 * inputs.vehicle.drivetrainEfficiency, 0)} % / regen {fmt(100 * inputs.vehicle.regenEfficiency, 0)} %</td><td>{fmt(m!.wheel_traction_kwh, 2)} kWh at wheels</td><td>{fmt(m!.energy_intensity_wh_km, 1)} Wh/km at bus</td>
                    <td style={{ textAlign: 'left' }}>{m!.unmet_kwh! > 1e-9 ? <span style={{ color: 'var(--err)' }}>{fmt(m!.unmet_s, 0)} s of unmet demand</span> : 'all demand met'}</td></tr>
                </tbody>
              </table></div>
            </Panel>
          )}
        </>
      )}
    </div>
  );
}
