import { useEffect, useState } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import {
  CloudRain,
  FilePlus2,
  FolderKanban,
  Layers,
  LayoutDashboard,
  LogOut,
  Map as MapIcon,
  Menu,
  ShieldAlert,
  X,
} from 'lucide-react';
import { auth, authFetch, logOut, signInWithGoogle } from './lib/firebase.ts';
import type { AppView, IncidentCluster, OverviewData, UserProfile } from './types.ts';
import { OverviewView } from './components/OverviewView.tsx';
import { SatelliteMap } from './components/SatelliteMap.tsx';
import { IntakeView } from './components/IntakeView.tsx';
import { CaseWorkbenchView } from './components/CaseWorkbenchView.tsx';
import { FraudView } from './components/FraudView.tsx';
import { WeatherRiskView } from './components/WeatherRiskView.tsx';
import { ArchitectureView } from './components/ArchitectureView.tsx';

const NAV_ITEMS: Array<{ id: AppView; label: string; icon: typeof LayoutDashboard }> = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'map', label: 'Satellite & Clusters', icon: MapIcon },
  { id: 'intake', label: 'Submit Complaint', icon: FilePlus2 },
  { id: 'cases', label: 'Case Workbench', icon: FolderKanban },
  { id: 'fraud', label: 'Fraud & Integrity', icon: ShieldAlert },
  { id: 'weather', label: 'Weather & Risk', icon: CloudRain },
  { id: 'architecture', label: 'Architecture', icon: Layers },
];

export default function App() {
  const [view, setView] = useState<AppView>('overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [overview, setOverview] = useState<OverviewData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedClusterId, setSelectedClusterId] = useState<number | null>(null);
  const [userProfile, setUserProfile] = useState<UserProfile | null>(null);
  const [authBusy, setAuthBusy] = useState(false);
  const [mapsQuotaExceeded, setMapsQuotaExceeded] = useState(false);

  // Listen for Case A Google Maps quota events
  useEffect(() => {
    const onQuota = () => setMapsQuotaExceeded(true);
    window.addEventListener('gmp-quota-exceeded', onQuota);
    return () => window.removeEventListener('gmp-quota-exceeded', onQuota);
  }, []);

  const loadOverview = async () => {
    try {
      setError(null);
      const resp = await fetch('/api/overview');
      const json = (await resp.json()) as OverviewData & { error?: string };
      if (!resp.ok) throw new Error(json.error || 'Unable to load dashboard data.');
      setOverview(json);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network error loading dashboard.');
    } finally {
      setLoading(false);
    }
  };

  const loadMe = async () => {
    if (!auth.currentUser) {
      setUserProfile(null);
      return;
    }
    try {
      const resp = await authFetch('/api/me');
      if (resp.ok) {
        const json = (await resp.json()) as { user: UserProfile };
        setUserProfile(json.user);
      }
    } catch {
      // ignore background profile sync error
    }
  };

  useEffect(() => {
    void loadOverview();
    const unsub = onAuthStateChanged(auth, (fbUser) => {
      if (fbUser) {
        void loadMe();
      } else {
        setUserProfile(null);
      }
    });
    return () => unsub();
  }, []);

  const handleSignIn = async () => {
    setAuthBusy(true);
    try {
      await signInWithGoogle();
      await loadMe();
    } catch (err) {
      console.error('Google Sign-In failed:', err);
    } finally {
      setAuthBusy(false);
    }
  };

  const handleSignOut = async () => {
    await logOut();
    setUserProfile(null);
  };

  const handleOpenCluster = (cluster: IncidentCluster) => {
    setSelectedClusterId(cluster.id);
    setView('cases');
    setMobileMenuOpen(false);
  };

  const activeNavLabel = NAV_ITEMS.find((i) => i.id === view)?.label ?? 'Overview';

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-[#0F172A] flex flex-col">
      {/* Demo Key quota defense banner (Case A) */}
      {mapsQuotaExceeded && (
        <div className="bg-amber-50 border-b border-amber-200 text-amber-900 px-4 py-2.5 text-xs md:text-sm text-center sticky top-0 z-50 shadow-sm">
          <span>
            Google Maps Platform quota reached. If you are the app owner, visit{' '}
            <a
              href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
              target="_blank"
              rel="noopener noreferrer"
              className="underline font-semibold text-amber-950 hover:text-amber-800"
            >
              maps developer site
            </a>{' '}
            for instructions to update your account.
          </span>
        </div>
      )}

      <div className="flex flex-1 min-h-0">
        {/* Desktop Sidebar */}
        <aside className="hidden lg:flex w-[248px] shrink-0 flex-col border-r border-slate-200 bg-white">
          <div className="h-16 flex items-center px-6 border-b border-slate-200">
            <button
              type="button"
              onClick={() => setView('overview')}
              className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0 cursor-pointer"
            >
              CivicResolve
            </button>
          </div>

          <nav className="flex-1 p-3 space-y-1">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = view === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setView(item.id)}
                  className={`w-full flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'bg-[#0F172A] text-white'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>

          <div className="border-t border-slate-200 p-4 text-xs">
            <p className="font-semibold text-slate-800">Nagpur Municipal Grid</p>
            <p className="mt-0.5 text-slate-500">H3 Resolution-8 Active</p>
            {userProfile ? (
              <div className="mt-3 pt-3 border-t border-slate-100 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-semibold text-slate-900 truncate">{userProfile.displayName}</p>
                  <p className="text-[11px] text-slate-500 capitalize">
                    {userProfile.role} · Score {userProfile.reliabilityScore}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleSignOut}
                  title="Sign out"
                  className="p-1.5 rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
                >
                  <LogOut className="h-4 w-4" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={authBusy}
                onClick={handleSignIn}
                className="mt-3 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 cursor-pointer"
              >
                {authBusy ? 'Signing in...' : 'Sign in with Google'}
              </button>
            )}
          </div>
        </aside>

        {/* Mobile drawer */}
        {mobileMenuOpen && (
          <div className="fixed inset-0 z-40 lg:hidden flex">
            <div className="w-64 bg-white border-r border-slate-200 flex flex-col h-full shadow-xl">
              <div className="h-16 flex items-center justify-between px-5 border-b border-slate-200">
                <span className="font-display text-lg font-bold text-slate-900">CivicResolve</span>
                <button
                  type="button"
                  onClick={() => setMobileMenuOpen(false)}
                  className="p-1 text-slate-600"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
              <nav className="flex-1 p-3 space-y-1">
                {NAV_ITEMS.map((item) => {
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setView(item.id);
                        setMobileMenuOpen(false);
                      }}
                      className={`w-full flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium ${
                        view === item.id
                          ? 'bg-[#0F172A] text-white'
                          : 'text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      <Icon className="h-4 w-4" />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </nav>
            </div>
            <div
              className="flex-1 bg-slate-900/40"
              onClick={() => setMobileMenuOpen(false)}
            />
          </div>
        )}

        {/* Main Viewport */}
        <div className="flex-1 flex flex-col min-w-0">
          <header className="h-16 bg-white border-b border-slate-200 px-4 sm:px-6 flex items-center justify-between gap-4 shrink-0">
            <div className="flex items-center gap-3 min-w-0">
              <button
                type="button"
                onClick={() => setMobileMenuOpen(true)}
                className="lg:hidden p-1.5 rounded-md text-slate-600 hover:bg-slate-100"
                aria-label="Open navigation"
              >
                <Menu className="h-5 w-5" />
              </button>
              <div className="flex items-center gap-2 text-sm min-w-0">
                <span className="text-slate-400 hidden sm:inline">Nagpur</span>
                <span className="text-slate-300 hidden sm:inline" aria-hidden="true">/</span>
                <h1 className="font-semibold text-slate-900 truncate whitespace-nowrap">
                  {activeNavLabel}
                </h1>
              </div>
            </div>

            <div className="flex items-center gap-3 shrink-0">
              <button
                type="button"
                onClick={() => setView('intake')}
                className="rounded-lg bg-[#1D4ED8] px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Report Issue
              </button>
            </div>
          </header>

          <main className="flex-1 p-4 sm:p-6 max-w-[1440px] w-full mx-auto">
            {loading ? (
              <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
                Loading Nagpur civic intelligence dashboard...
              </div>
            ) : error ? (
              <div className="rounded-xl border border-red-200 bg-red-50 p-6 text-sm text-red-800 flex items-center justify-between gap-4">
                <span>{error}</span>
                <button
                  type="button"
                  onClick={() => void loadOverview()}
                  className="rounded-md bg-white border border-red-200 px-3 py-1.5 text-xs font-semibold text-red-800 hover:bg-red-100 cursor-pointer"
                >
                  Retry
                </button>
              </div>
            ) : !overview ? null : view === 'overview' ? (
              <OverviewView
                data={overview}
                onNavigate={setView}
                onOpenCluster={handleOpenCluster}
              />
            ) : view === 'map' ? (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-base font-semibold text-slate-900">
                      Nagpur Satellite View &amp; Grouped Incident Clusters
                    </h2>
                    <p className="text-xs text-slate-500">
                      Click any marker to inspect all citizen reports grouped at that location,
                      evidence photos, and department routing.
                    </p>
                  </div>
                </div>
                <SatelliteMap
                  clusters={overview.clusters}
                  weatherZones={overview.weather}
                  heightClass="h-[600px]"
                  selectedClusterId={selectedClusterId}
                  onSelectCluster={handleOpenCluster}
                  defaultZoom={12}
                />
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                  {overview.clusters.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => handleOpenCluster(c)}
                      className="text-left rounded-xl border border-slate-200 bg-white p-4 hover:border-[#1D4ED8] transition-colors cursor-pointer"
                    >
                      <div className="flex items-baseline justify-between gap-2 text-xs">
                        <span className="font-mono text-slate-500">{c.clusterKey}</span>
                        <span className="font-mono font-semibold tabular-nums text-[#1D4ED8]">
                          {c.reportCount} reports
                        </span>
                      </div>
                      <p className="mt-1.5 text-sm font-semibold text-slate-900">{c.title}</p>
                      <p className="mt-1 text-xs text-slate-500">
                        {c.locationName} · {c.category}
                      </p>
                    </button>
                  ))}
                </div>
              </div>
            ) : view === 'intake' ? (
              <IntakeView
                zones={overview.zones}
                userProfile={userProfile}
                onComplaintCreated={(clusterId) => {
                  setSelectedClusterId(clusterId);
                  void loadOverview();
                  setView('cases');
                }}
                onRefreshUser={() => {
                  void loadMe();
                  void loadOverview();
                }}
              />
            ) : view === 'cases' ? (
              <CaseWorkbenchView
                initialClusterId={selectedClusterId}
                userProfile={userProfile}
                onRequireSignIn={() => void handleSignIn()}
                onDataChanged={() => void loadOverview()}
              />
            ) : view === 'fraud' ? (
              <FraudView />
            ) : view === 'weather' ? (
              <WeatherRiskView />
            ) : (
              <ArchitectureView />
            )}
          </main>
        </div>
      </div>
    </div>
  );
}
