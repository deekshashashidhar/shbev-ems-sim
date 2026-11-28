import { useEffect, useState } from 'react';
import { MODEL_VERSION_ID } from './model/constants';
import { supabaseConfigured } from './lib/supabase';
import { useLab } from './state';
import { Analytics } from './views/Analytics';
import { DataMethods } from './views/DataMethods';
import { DatasetExplorer } from './views/DatasetExplorer';
import { DutyLab } from './views/DutyLab';
import { Experiments } from './views/Experiments';
import { Forecast } from './views/Forecast';
import { Overview } from './views/Overview';
import { Report } from './views/Report';
import { Sensitivity } from './views/Sensitivity';
import { Strategies } from './views/Strategies';
import { SystemView } from './views/SystemView';
import { TripLab } from './views/TripLab';

const SECTIONS = [
  { key: 'overview', title: 'Overview', hint: 'Resource, system, equipment', heading: 'System overview', intro: 'Observed solar resource at the study sites and the simulated behaviour of the paper’s solar–hydrogen–battery vehicle over a baseline week.' },
  { key: 'lab', title: 'Simulation lab', hint: 'Configure, run, save', heading: 'Simulation laboratory', intro: 'Edit the vehicle, components, environment, schedule and horizon; run the physical model; save and rerun configurations.' },
  { key: 'system', title: 'System view', hint: 'Schematic replay', heading: 'System view', intro: 'The vehicle’s components and energy pathways, drawn from the computed state of the latest run.' },
  { key: 'analytics', title: 'Analytics', hint: 'Performance, balance, limits', heading: 'Performance analytics', intro: 'Generation and demand, hydrogen inventory, efficiencies, energy balance, operating limits and baseline comparison for the current run.' },
  { key: 'ai', title: 'AI and optimisation', hint: 'Strategies, sensitivity, forecasts', heading: 'AI, optimisation and sensitivity', intro: 'Strategy comparison against an optimal-dispatch benchmark, sensitivity and uncertainty analysis, and experimental solar forecasting.' },
  { key: 'data', title: 'Datasets', hint: 'Explore and export', heading: 'Dataset explorer', intro: 'Every stored record with its units, timestamps, source, version and quality flags. Queries run in the database (or on the bundled copy when offline), one page at a time.' },
  { key: 'experiments', title: 'Experiments', hint: 'History, reproduce, reports', heading: 'Experiments', intro: 'Every run with its configuration, data and model versions, validation result and assumptions. Reproduce, compare, export and report.' },
  { key: 'methods', title: 'Methods', hint: 'Equations, provenance', heading: 'Methods and provenance', intro: 'Where every number comes from: the paper, datasets, equations, parameter sources, metric definitions and limitations.' },
] as const;

type SectionKey = (typeof SECTIONS)[number]['key'];

function parseHash(): { section: SectionKey | 'report'; sub: string } {
  const [head = 'overview', sub = ''] = window.location.hash.replace(/^#/, '').split('/');
  if (head === 'report') return { section: 'report', sub };
  return { section: (SECTIONS.some((s) => s.key === head) ? head : 'overview') as SectionKey, sub };
}

function Tabs({ items, active, onSelect }: { items: { key: string; label: string }[]; active: string; onSelect: (k: string) => void }) {
  return (
    <div className="tabs" role="tablist">
      {items.map((t) => <button key={t.key} role="tab" aria-selected={active === t.key} onClick={() => onSelect(t.key)}>{t.label}</button>)}
    </div>
  );
}

export function App() {
  const [route, setRoute] = useState(parseHash);
  const { session, datasets, datasetsError, log } = useLab();
  useEffect(() => {
    const on = () => setRoute(parseHash());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  const navigate = (v: string) => { window.location.hash = v; window.scrollTo(0, 0); };
  const goLab = () => navigate('lab');
  const openRuns = () => navigate('experiments');
  const current = route.section === 'report' ? null : SECTIONS.find((s) => s.key === route.section)!;

  return (
    <div className="shell">
      <nav className="rail" aria-label="Sections">
        <div className="brand">
          <span className="brand-name">SHBEV Energy Lab</span>
          <span className="brand-sub">Solar–hydrogen–battery hybrid vehicle energy management</span>
        </div>
        <div className="nav">
          {SECTIONS.map((s) => (
            <button key={s.key} aria-current={route.section === s.key || (route.section === 'report' && s.key === 'experiments') ? 'page' : undefined} onClick={() => navigate(s.key)}>
              <span className="nav-title">{s.title}</span>
              <span className="nav-hint">{s.hint}</span>
            </button>
          ))}
        </div>
        <div className="rail-foot">
          <span className="status-line">
            <i className={`dot ${datasetsError ? 'err' : datasets ? 'ok' : ''}`} />
            {!supabaseConfigured ? (datasetsError ? 'Offline data unavailable' : 'Offline: bundled data') : datasetsError ? 'Database unreachable' : datasets ? `Database: ${datasets.length} datasets` : 'Connecting…'}
          </span>
          <span className="status-line">
            <i className={`dot ${session?.status === 'signed_in' ? 'ok' : session ? 'warn' : ''}`} />
            {session?.status === 'signed_in' ? 'Runs saved to database' : session ? 'Runs saved in this browser' : 'Checking session…'}
          </span>
          <span>{log.length} run{log.length === 1 ? '' : 's'} recorded</span>
          <span>Engine {MODEL_VERSION_ID}</span>
          <a href="https://zenodo.org/records/21597354" target="_blank" rel="noreferrer">Source paper (Zenodo)</a>
        </div>
      </nav>
      <main className="main">
        {current && (
          <header className="page-head">
            <div><h1>{current.heading}</h1><p>{current.intro}</p></div>
          </header>
        )}
        {route.section === 'overview' && <Overview goLab={goLab} />}
        {route.section === 'lab' && (
          <>
            <Tabs items={[{ key: '', label: 'Trip (one drive cycle, 1 s)' }, { key: 'duty', label: 'Duty (days, hourly weather)' }]} active={route.sub === 'duty' ? 'duty' : ''} onSelect={(k) => navigate(k ? `lab/${k}` : 'lab')} />
            {route.sub === 'duty' ? <DutyLab onOpenRuns={openRuns} /> : <TripLab onOpenRuns={openRuns} />}
          </>
        )}
        {route.section === 'system' && <SystemView goLab={goLab} />}
        {route.section === 'analytics' && <Analytics goLab={goLab} />}
        {route.section === 'ai' && (
          <>
            <Tabs items={[{ key: '', label: 'Strategies and optimisation' }, { key: 'sensitivity', label: 'Sensitivity and uncertainty' }, { key: 'forecast', label: 'Solar forecasting' }]}
              active={['sensitivity', 'forecast'].includes(route.sub) ? route.sub : ''} onSelect={(k) => navigate(k ? `ai/${k}` : 'ai')} />
            {route.sub === 'sensitivity' ? <Sensitivity /> : route.sub === 'forecast' ? <Forecast /> : <Strategies />}
          </>
        )}
        {route.section === 'data' && <DatasetExplorer />}
        {route.section === 'experiments' && <Experiments navigate={navigate} />}
        {route.section === 'report' && <Report runId={route.sub} back={openRuns} />}
        {route.section === 'methods' && <DataMethods />}
      </main>
    </div>
  );
}
