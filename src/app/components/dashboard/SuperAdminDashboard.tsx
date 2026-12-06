import { useState, useEffect, useCallback } from 'react';
import { loadAllMembers } from '../../../lib/komsel';
import { getAge, getAnniversaryYears, anniversaryInfo, parseLocalDate } from '../../../lib/age';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { api } from '../../../lib/api';
import { Alert } from '@mui/material';
import PendingApprovals from './PendingApprovals';
import CongregationManagement from '../modules/CongregationManagement';
import AttendanceManagement from '../modules/AttendanceManagement';
import KomselManagement from '../modules/KomselManagement';
import FinanceManagement from '../modules/FinanceManagement';
import InventoryManagement from '../modules/InventoryManagement';
import UserManagement from '../modules/UserManagement';
import AnnouncementManagement from '../modules/AnnouncementManagement';
import WaBlastManagement from '../modules/WaBlastManagement';
import PelayanManagement from '../modules/PelayanManagement';
import GalleryManagement from '../modules/GalleryManagement';
import TeamManagement from '../modules/TeamManagement';
import RegistrationManagement from '../modules/RegistrationManagement';
import KomisiManagement from '../modules/KomisiManagement';
import ScheduleManagement from '../modules/ScheduleManagement';
import ActivityLogManagement from '../modules/ActivityLogManagement';
import ErrorBoundary from '../common/ErrorBoundary';
import AdminChatDrawer from './AdminChatDrawer';
import { useAutoRefresh } from '../../hooks/useAutoRefresh';
import { sendHeartbeat } from '../../../lib/auditLogger';
// @ts-ignore
import gbiLogo from '../../../imports/pngegg__1_-1.png';
import {
  LayoutDashboard, Users, ClipboardCheck, CalendarCheck, Group,
  Wallet, Package, HandHelping, Megaphone, ShieldCheck, Menu, X,
  LogOut, ChevronRight, ChevronDown, Cake, Gift, Images, UserRound, Activity,
  HeartHandshake, Heart, Phone, MessageSquare, Building2, BookOpen, Layers, Coins, FileText, Sun, Moon, Monitor, Sparkles, Sliders, Eye} from 'lucide-react';


// ── Birthday & Anniversary helpers ───────────────────────────────────────────
function getDayOfYear(date: Date) {
  const start = new Date(date.getFullYear(), 0, 0);
  return Math.floor((date.getTime() - start.getTime()) / 86400000);
}

/** Days until the next birthday and turning age (completed years on birthday) */
function birthdayInfo(birthDate: string): { daysUntil: number; age: number; turningAge: number } | null {
  if (!birthDate) return null;
  const birth = parseLocalDate(birthDate);
  if (!birth) return null;
  const age = getAge(birthDate);
  if (age < 0) return null;
  const today = new Date();
  const todayReset = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  let next = new Date(today.getFullYear(), birth.getMonth(), birth.getDate());
  if (next < todayReset) next = new Date(today.getFullYear() + 1, birth.getMonth(), birth.getDate());
  const daysUntil = Math.round((next.getTime() - todayReset.getTime()) / 86400000);
  const turningAge = next.getFullYear() - birth.getFullYear();
  return { daysUntil, age, turningAge };
}

interface AnniversaryEntry {
  key: string;
  names: string;
  spouseName?: string;
  member: any;
  spouseMember?: any;
  marriageDate: string;
  daysUntil: number;
  years: number;
  isToday: boolean;
  phones: string[];
}

function getWeddingAnniversaries(members: any[]): AnniversaryEntry[] {
  const eligible = members.filter(m => m.marriageDate && m.maritalStatus !== 'single');
  const processedKeys = new Set<string>();
  const entries: AnniversaryEntry[] = [];

  for (const m of eligible) {
    if (processedKeys.has(m.id)) continue;
    const info = anniversaryInfo(m.marriageDate);
    if (!info || info.daysUntil > 30) continue;

    // Deduplicate spouse if both are in congregation
    let spouse: any = null;
    if (m.spouseName) {
      spouse = eligible.find(other =>
        other.id !== m.id &&
        (other.name.toLowerCase().trim() === m.spouseName.toLowerCase().trim() ||
         (other.spouseName && other.spouseName.toLowerCase().trim() === m.name.toLowerCase().trim()))
      );
    }

    if (spouse) {
      processedKeys.add(spouse.id);
    }
    processedKeys.add(m.id);

    const coupleName = spouse
      ? `${m.name} & ${spouse.name}`
      : (m.spouseName ? `${m.name} & ${m.spouseName}` : m.name);

    const phones = [
      ...(m.phones || (m.phone ? [m.phone] : [])),
      ...(spouse ? (spouse.phones || (spouse.phone ? [spouse.phone] : [])) : [])
    ].filter(Boolean);

    entries.push({
      key: spouse ? `${m.id}-${spouse.id}` : m.id,
      names: coupleName,
      spouseName: m.spouseName || (spouse ? spouse.name : undefined),
      member: m,
      spouseMember: spouse,
      marriageDate: m.marriageDate,
      daysUntil: info.daysUntil,
      years: info.years,
      isToday: info.isToday,
      phones,
    });
  }

  return entries.sort((a, b) => a.daysUntil - b.daysUntil);
}

const MONTHS_ID = ['Jan','Feb','Mar','Apr','Mei','Jun','Jul','Ags','Sep','Okt','Nov','Des'];

const NAV_ICONS: Record<string, any> = {
  dashboard:       LayoutDashboard,
  userManagement:  ShieldCheck,
  pendingApprovals:ClipboardCheck,
  activityLog:     Activity,
  jemaat:          Users,
  absensi:         CalendarCheck,
  komsel:          Group,
  keuangan:        Wallet,
  inventaris:      Package,
  pelayan:         HandHelping,
  pengumuman:      Megaphone,
  galeri:          Images,
  tim:             UserRound,
  registrasi:      ClipboardCheck,
};

export default function SuperAdminDashboard() {
  const navigate = useNavigate();
  const { user, signOut, refreshSession } = useAuth();
  // Tab lives in the URL so the phone's Back button steps through tabs instead of leaving the app.
  const [searchParams] = useSearchParams();
  const activeTab = searchParams.get('tab') || 'dashboard';
  const setActiveTab = (key: string) => {
    if (key !== activeTab) navigate(key === 'dashboard' ? '/dashboard' : `/dashboard?tab=${key}`);
  };
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);

  // ── Gen-Z Dark Mode & Appearance Preferences ─────────────────────────
  const [themeMode, setThemeMode] = useState<'light' | 'dark' | 'dim' | 'auto'>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('gjt_theme_prefs') || '{}');
      if (['light', 'dark', 'dim', 'auto'].includes(saved.themeMode)) return saved.themeMode;
    } catch {}
    return 'light';
  });
  const [brightness, setBrightness] = useState<number>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('gjt_theme_prefs') || '{}');
      if (typeof saved.brightness === 'number') return saved.brightness;
    } catch {}
    return 100;
  });
  const [warmMode, setWarmMode] = useState<boolean>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('gjt_theme_prefs') || '{}');
      return Boolean(saved.warmMode);
    } catch {}
    return false;
  });
  const [showAppearanceModal, setShowAppearanceModal] = useState(false);

  useEffect(() => {
    const root = document.documentElement;
    const resolveEffective = () => {
      if (themeMode === 'auto') {
        return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
      }
      return themeMode;
    };
    const apply = () => {
      const eff = resolveEffective();
      root.classList.remove('theme-light', 'theme-dark', 'theme-dim');
      root.classList.add(`theme-${eff}`);
      root.classList.toggle('theme-warm', warmMode);
      root.style.setProperty('--app-brightness', String(brightness / 100));
    };
    apply();
    try {
      localStorage.setItem('gjt_theme_prefs', JSON.stringify({ themeMode, brightness, warmMode }));
    } catch {}
    const mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
    if (mq && themeMode === 'auto') {
      mq.addEventListener('change', apply);
      return () => mq.removeEventListener('change', apply);
    }
  }, [themeMode, brightness, warmMode]);

  const isDarkActive = themeMode === 'dark' || themeMode === 'dim' || (themeMode === 'auto' && typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches);
  const toggleQuickDark = () => {
    setThemeMode(prev => (prev === 'dark' || prev === 'dim') ? 'light' : 'dark');
  };
  const [stats, setStats] = useState({
    totalMembers: 0,
    totalKomsel: 0,
    pendingApprovals: 0,
    todayAttendance: 0,
    todayKomisiAttendance: 0,
    totalTodayAttendance: 0,
  });
  const [members, setMembers] = useState<any[]>([]);
  const [adminChatOpen, setAdminChatOpen] = useState(false);
  const [pendingTaskCount, setPendingTaskCount] = useState(0);
  const handlePendingTaskCountChange = useCallback((count: number) => {
    setPendingTaskCount(prev => prev === count ? prev : count);
  }, []);
  const [unreadChatCount, setUnreadChatCount] = useState(0);
  const handleUnreadChatCountChange = useCallback((count: number) => {
    setUnreadChatCount(prev => prev === count ? prev : count);
  }, []);

  const isSuperAdmin = user?.role === 'super_admin';
  const permissions = user?.permissions || {};

  const isKeuanganActive = ['keuangan', 'kasBank', 'generalLedger', 'pattyCash', 'kasKecil', 'laporanKeuangan'].includes(activeTab);
  const [keuanganMenuOpen, setKeuanganMenuOpen] = useState(true);

  // Auto-expand keuangan sub-items if active tab is in keuangan family
  useEffect(() => {
    if (isKeuanganActive) {
      setKeuanganMenuOpen(true);
    }
  }, [isKeuanganActive]);

  const allSubKeuanganItems = [
    { label: 'Kas Bank',          key: 'kasBank',          icon: Building2 },
    { label: 'General Ledger',    key: 'generalLedger',    icon: BookOpen },
    { label: 'Patty Cash',        key: 'pattyCash',        icon: Coins },
    { label: 'Kas Kecil',         key: 'kasKecil',         icon: Layers },
    { label: 'Laporan Keuangan',  key: 'laporanKeuangan',  icon: FileText },
  ];
  const allowedKeuanganIds: string[] | undefined = (user as any)?.permissions?.allowedKeuangan;
  const subKeuanganItems = isSuperAdmin || !Array.isArray(allowedKeuanganIds) || allowedKeuanganIds.length === 0
    ? allSubKeuanganItems
    : allSubKeuanganItems.filter(sub => allowedKeuanganIds.includes(sub.key));

  const isPengumumanActive = ['pengumuman', 'blastWa'].includes(activeTab);
  const [pengumumanMenuOpen, setPengumumanMenuOpen] = useState(true);

  useEffect(() => {
    if (isPengumumanActive) {
      setPengumumanMenuOpen(true);
    }
  }, [isPengumumanActive]);

  const subPengumumanItems = [
    { label: 'Kelola Pengumuman', key: 'pengumuman', icon: Megaphone },
    { label: 'Blast WA',          key: 'blastWa',    icon: MessageSquare },
  ];

  const navItems = [
    { label: 'Dashboard',         key: 'dashboard',        visible: true },
    { label: 'User Management',   key: 'userManagement',   visible: isSuperAdmin },
    { label: 'Pending Approvals', key: 'pendingApprovals', visible: isSuperAdmin },
    { label: 'Log Aktivitas',     key: 'activityLog',      visible: isSuperAdmin },
    { label: 'Data Jemaat',       key: 'jemaat',           visible: isSuperAdmin || Boolean(permissions.viewJemaat || permissions.editJemaat) },
    { label: 'Absensi',           key: 'absensi',          visible: isSuperAdmin || Boolean(permissions.viewAbsensi || permissions.viewAbsen || permissions.editAbsensi || permissions.editAbsen || permissions.manageAbsensi) },
    { label: 'Komsel',            key: 'komsel',           visible: isSuperAdmin || Boolean(permissions.viewKomsel || permissions.editKomsel) },
    { label: 'Keuangan',          key: 'keuangan',         visible: isSuperAdmin || Boolean(permissions.viewKeuangan || permissions.editKeuangan), isDropdown: true },
    { label: 'Inventaris',        key: 'inventaris',       visible: isSuperAdmin || Boolean(permissions.viewInventaris || permissions.editInventaris) },
    { label: 'Pelayan',           key: 'pelayan',          visible: isSuperAdmin || Boolean(permissions.viewPelayan || permissions.editPelayan) },
    { label: 'Pengumuman',        key: 'pengumuman',       visible: isSuperAdmin || Boolean(permissions.viewPengumuman || permissions.editPengumuman), isDropdown: true },
    { label: 'Galeri Foto',       key: 'galeri',           visible: isSuperAdmin || Boolean(permissions.viewGaleri || permissions.editGaleri) },
    { label: 'Komisi',            key: 'komisi',           visible: isSuperAdmin || Boolean(permissions.viewKomisi || permissions.editKomisi || (permissions.allowedKomisi && permissions.allowedKomisi.length > 0) || (permissions.komisiLeaderOf && permissions.komisiLeaderOf.length > 0)) },
    { label: 'Jadwal Pelayanan',  key: 'jadwal',           visible: isSuperAdmin || Boolean(permissions.viewJadwal || permissions.editJadwal) },
    { label: 'Tim Pelayanan',     key: 'tim',              visible: isSuperAdmin || Boolean(permissions.viewTim || permissions.viewTeam || permissions.editTim || permissions.editTeam) },
    { label: 'Pendaftaran',       key: 'registrasi',       visible: isSuperAdmin || Boolean(permissions.viewPendaftaran || permissions.editPendaftaran || permissions.viewRegistrasi || permissions.editRegistrasi) },
  ].filter(t => t.visible);

  const getActiveLabel = () => {
    const subMatch = subKeuanganItems.find(s => s.key === activeTab);
    if (subMatch) return `Keuangan > ${subMatch.label}`;
    const subPengMatch = subPengumumanItems.find(s => s.key === activeTab);
    if (subPengMatch) return `Pengumuman > ${subPengMatch.label}`;
    return navItems.find(n => n.key === activeTab)?.label ?? 'Dashboard';
  };
  const currentLabel = getActiveLabel();

  // Guard: if user lands on an unpermitted tab, redirect to dashboard
  useEffect(() => {
    const validKeys = [...navItems.map(n => n.key), ...subKeuanganItems.map(s => s.key), ...subPengumumanItems.map(s => s.key)];
    if (validKeys.length > 0 && !validKeys.includes(activeTab)) {
      setActiveTab('dashboard');
    }
  }, [activeTab, navItems]);

  // Run heartbeat on mount and tab change; refresh session silently on mount only
  useEffect(() => {
    refreshSession?.();
  }, []);

  useEffect(() => {
    if (activeTab === 'dashboard') {
      loadStats();
      loadMembers();
    }
    // Heartbeat ping immediately and every 30s
    sendHeartbeat();
    const interval = setInterval(() => {
      sendHeartbeat();
    }, 30_000);
    return () => clearInterval(interval);
  }, [activeTab]);


  // Only poll dashboard stats + members when on the dashboard tab
  useAutoRefresh(() => {
    if (activeTab === 'dashboard') {
      loadStats();
      loadMembers();
    }
  }, 30_000);

  const loadMembers = async () => {
    try {
      const all = await loadAllMembers();
      setMembers(prev => {
        if (prev.length === all.length && prev[0]?.id === all[0]?.id) return prev;
        return all;
      });
    } catch {}
  };

  const loadStats = async () => {
    try {
      const result = await api.get('/api/stats/dashboard');
      if (result.success && result.stats) {
        setStats(prev => {
          if (JSON.stringify(prev) === JSON.stringify(result.stats)) return prev;
          return result.stats;
        });
      }
    } catch {}
  };

  const handleSignOut = async () => { await signOut(); navigate('/jemaat'); };

  return (
    <div className="min-h-screen bg-gray-50 flex overflow-x-hidden">

      {/* ── Mobile overlay backdrop ── */}
      {mobileDrawerOpen && (
        <div
          className="fixed inset-0 bg-black/50 z-30 md:hidden"
          onClick={() => setMobileDrawerOpen(false)}
        />
      )}

      {/* ── Sidebar (desktop: fixed, mobile: drawer) ── */}
      <aside className={`
        fixed inset-y-0 left-0 z-40 flex flex-col bg-gradient-to-b from-blue-900 to-indigo-900 text-white transition-all duration-300
        md:translate-x-0
        ${mobileDrawerOpen ? 'translate-x-0 w-64' : '-translate-x-full md:translate-x-0'}
        ${sidebarOpen ? 'md:w-60' : 'md:w-16'}
        safe-left safe-top safe-bottom
      `}>

        {/* Logo / toggle */}
        <div className="flex items-center justify-between border-b border-white/10 px-3 py-4">
          {(sidebarOpen || mobileDrawerOpen) ? (
            <>
              <div className="flex items-center gap-2 min-w-0">
                <img src={gbiLogo} alt="GBI Logo" className="w-9 h-9 rounded-full object-cover flex-shrink-0 bg-white" />
                <span className="text-sm font-semibold leading-tight">GBI Jelambar<br/>Timur</span>
              </div>
              <button
                onClick={() => { setSidebarOpen(false); setMobileDrawerOpen(false); }}
                className="p-2 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl hover:bg-white/10 active:bg-white/20 flex-shrink-0"
              >
                <X size={20} />
              </button>
            </>
          ) : (
            <button
              onClick={() => setSidebarOpen(true)}
              className="p-2 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl hover:bg-white/10 active:bg-white/20 mx-auto"
            >
              <Menu size={20} />
            </button>
          )}
        </div>

        {/* Nav items */}
        <nav className="flex-1 overflow-y-auto py-3 space-y-0.5 px-2">
          {navItems.map(item => {
            const Icon = NAV_ICONS[item.key] ?? LayoutDashboard;
            const active = activeTab === item.key;
            const isKeu = item.key === 'keuangan';

            if (isKeu) {
              return (
                <div key="keuangan-group" className="space-y-0.5">
                  <button
                    onClick={() => {
                      if (!sidebarOpen && !mobileDrawerOpen) {
                        setSidebarOpen(true);
                        setKeuanganMenuOpen(true);
                        return;
                      }
                      setKeuanganMenuOpen(prev => !prev);
                      if (!isKeuanganActive) {
                        setActiveTab('kasBank');
                      }
                    }}
                    title={(!sidebarOpen && !mobileDrawerOpen) ? 'Keuangan' : undefined}
                    className={`w-full flex items-center gap-3 px-3 py-3 min-h-[46px] rounded-xl text-sm font-medium transition-all duration-150 group active:scale-[0.98]
                      ${isKeuanganActive ? 'bg-white/15 text-white shadow-xs' : 'text-white/70 hover:bg-white/10 hover:text-white'}`}
                  >
                    <Icon size={18} className="flex-shrink-0" />
                    {(sidebarOpen || mobileDrawerOpen) && (
                      <>
                        <span className="flex-1 text-left truncate">Keuangan</span>
                        <ChevronDown
                          size={15}
                          className={`opacity-70 transition-transform duration-200 ${keuanganMenuOpen ? 'rotate-180' : ''}`}
                        />
                      </>
                    )}
                  </button>

                  {/* Sub-menu nested items */}
                  {keuanganMenuOpen && (sidebarOpen || mobileDrawerOpen) && (
                    <div className="pl-3 pr-1 py-1 space-y-1 border-l-2 border-white/20 ml-4 my-1">
                      {subKeuanganItems.map(sub => {
                        const SubIcon = sub.icon;
                        const isSubActive = activeTab === sub.key;
                        return (
                          <button
                            key={sub.key}
                            onClick={() => {
                              setActiveTab(sub.key);
                              setMobileDrawerOpen(false);
                            }}
                            className={`w-full flex items-center gap-2.5 px-3 py-2 min-h-[38px] rounded-lg text-xs font-semibold transition-all duration-150 active:scale-[0.98]
                              ${isSubActive
                                ? 'bg-white text-blue-900 shadow-sm font-bold'
                                : 'text-white/75 hover:bg-white/10 hover:text-white'
                              }`}
                          >
                            <span className={`text-[10px] ${isSubActive ? 'text-blue-900' : 'text-white/50'}`}>&gt;</span>
                            <SubIcon size={14} className="flex-shrink-0 opacity-80" />
                            <span className="truncate">{sub.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            }

            if (item.key === 'pengumuman') {
              return (
                <div key="pengumuman-group" className="space-y-0.5">
                  <button
                    onClick={() => {
                      if (!sidebarOpen && !mobileDrawerOpen) {
                        setSidebarOpen(true);
                        setPengumumanMenuOpen(true);
                        return;
                      }
                      setPengumumanMenuOpen(prev => !prev);
                      if (!isPengumumanActive) {
                        setActiveTab('pengumuman');
                      }
                    }}
                    title={(!sidebarOpen && !mobileDrawerOpen) ? 'Pengumuman' : undefined}
                    className={`w-full flex items-center gap-3 px-3 py-3 min-h-[46px] rounded-xl text-sm font-medium transition-all duration-150 group active:scale-[0.98]
                      ${isPengumumanActive ? 'bg-white/15 text-white shadow-xs' : 'text-white/70 hover:bg-white/10 hover:text-white'}`}
                  >
                    <Icon size={18} className="flex-shrink-0" />
                    {(sidebarOpen || mobileDrawerOpen) && (
                      <>
                        <span className="flex-1 text-left truncate">Pengumuman</span>
                        <ChevronDown
                          size={15}
                          className={`opacity-70 transition-transform duration-200 ${pengumumanMenuOpen ? 'rotate-180' : ''}`}
                        />
                      </>
                    )}
                  </button>

                  {pengumumanMenuOpen && (sidebarOpen || mobileDrawerOpen) && (
                    <div className="pl-3 pr-1 py-1 space-y-1 border-l-2 border-white/20 ml-4 my-1">
                      {subPengumumanItems.map(sub => {
                        const SubIcon = sub.icon;
                        const isSubActive = activeTab === sub.key;
                        return (
                          <button
                            key={sub.key}
                            onClick={() => {
                              setActiveTab(sub.key);
                              setMobileDrawerOpen(false);
                            }}
                            className={`w-full flex items-center gap-2.5 px-3 py-2 min-h-[38px] rounded-lg text-xs font-semibold transition-all duration-150 active:scale-[0.98]
                              ${isSubActive
                                ? 'bg-white text-blue-900 shadow-sm font-bold'
                                : 'text-white/75 hover:bg-white/10 hover:text-white'
                              }`}
                          >
                            <span className={`text-[10px] ${isSubActive ? 'text-blue-900' : 'text-white/50'}`}>&gt;</span>
                            <SubIcon size={14} className="flex-shrink-0 opacity-80" />
                            <span className="truncate">{sub.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            }

            return (
              <button
                key={item.key}
                onClick={() => { setActiveTab(item.key); setMobileDrawerOpen(false); }}
                title={(!sidebarOpen && !mobileDrawerOpen) ? item.label : undefined}
                className={`w-full flex items-center gap-3 px-3 py-3 min-h-[46px] rounded-xl text-sm font-medium transition-all duration-150 group active:scale-[0.98]
                  ${active ? 'bg-white text-blue-900 shadow-sm' : 'text-white/70 hover:bg-white/10 hover:text-white'}`}
              >
                <Icon size={18} className="flex-shrink-0" />
                {(sidebarOpen || mobileDrawerOpen) && (
                  <>
                    <span className="flex-1 text-left truncate">{item.label}</span>
                    {active && <ChevronRight size={14} className="opacity-50" />}
                  </>
                )}
              </button>
            );
          })}
        </nav>

        {/* User + Appearance Settings + logout */}
        <div className={`border-t border-white/10 p-3 space-y-2 ${(!sidebarOpen && !mobileDrawerOpen) ? 'md:flex md:flex-col md:items-center' : ''}`}>
          <button
            type="button"
            onClick={() => setShowAppearanceModal(true)}
            title="Pengaturan Profil & Tampilan (Dark Mode)"
            className={`flex items-center rounded-xl transition-all cursor-pointer group active:scale-[0.98] ${
              (!sidebarOpen && !mobileDrawerOpen)
                ? 'w-10 h-10 justify-center p-0 mx-auto hover:ring-2 hover:ring-white/30'
                : 'w-full gap-2.5 px-2.5 py-2.5 bg-white/5 hover:bg-white/15 text-left'
            }`}
          >
            <div className={`${(!sidebarOpen && !mobileDrawerOpen) ? 'w-10 h-10 rounded-xl' : 'w-8 h-8 rounded-lg'} bg-gradient-to-br from-indigo-400 to-purple-500 flex items-center justify-center text-white font-bold text-xs shrink-0 shadow-xs`}>
              {(user?.name || 'A').slice(0, 2).toUpperCase()}
            </div>
            {(sidebarOpen || mobileDrawerOpen) && (
              <div className="flex-1 min-w-0">
                <p className="text-sm font-semibold text-white truncate leading-tight">{user?.name}</p>
                <p className="text-[11px] text-blue-300 truncate flex items-center gap-1 mt-0.5">
                  <Sliders size={10} />
                  <span>{isDarkActive ? 'Dark Mode' : 'Light Mode'} • Setting</span>
                </p>
              </div>
            )}
          </button>
          <button
            onClick={handleSignOut}
            title={(!sidebarOpen && !mobileDrawerOpen) ? 'Keluar' : undefined}
            className={`flex items-center rounded-xl text-sm text-white/80 hover:bg-white/10 active:bg-white/20 hover:text-white transition-all cursor-pointer ${
              (!sidebarOpen && !mobileDrawerOpen)
                ? 'w-10 h-10 justify-center p-0 mx-auto'
                : 'gap-2.5 w-full px-3 py-3 min-h-[46px]'
            }`}
          >
            <LogOut size={18} className="flex-shrink-0" />
            {(sidebarOpen || mobileDrawerOpen) && <span>Keluar</span>}
          </button>
        </div>
      </aside>

      {/* ── Main content ── */}
      <div className={`flex-1 min-w-0 flex flex-col min-h-screen transition-all duration-300 ml-0 ${sidebarOpen ? 'md:ml-60' : 'md:ml-16'}`}>

        {/* Topbar */}
        <header className="bg-white border-b border-gray-200 px-4 md:px-6 pb-4 flex items-center justify-between sticky top-0 z-30 safe-header">
          <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
            {/* Mobile hamburger */}
            <button
              onClick={() => setMobileDrawerOpen(true)}
              className="md:hidden p-2.5 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-gray-700 hover:bg-gray-100 active:bg-gray-200 transition-colors"
              aria-label="Buka Menu"
            >
              <Menu size={22} />
            </button>
            <div className="min-w-0">
              <h1 className="text-base md:text-lg font-bold text-gray-900 leading-tight truncate">{currentLabel}</h1>
              <p className="text-xs text-gray-400 hidden sm:block truncate">Gereja Jelambar Timur</p>
            </div>
          </div>
          <div className="flex items-center gap-1.5 sm:gap-2 md:gap-3 shrink-0">
            {stats.pendingApprovals > 0 && isSuperAdmin && (
              <button onClick={() => setActiveTab('pendingApprovals')}
                className="flex items-center gap-1 bg-orange-50 border border-orange-200 text-orange-700 text-[11px] sm:text-xs font-semibold px-2 sm:px-3 py-1.5 min-h-[38px] rounded-full hover:bg-orange-100 whitespace-nowrap shrink-0">
                <ClipboardCheck size={14} className="shrink-0" />
                <span>{stats.pendingApprovals}</span>
                <span className="hidden sm:inline">Pending</span>
              </button>
            )}

            {/* Animated Gen-Z Dark Mode Quick Toggle */}
            <button
              type="button"
              onClick={toggleQuickDark}
              className="flex items-center justify-center gap-1.5 px-2.5 py-2 min-h-[38px] min-w-[38px] rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold shadow-2xs transition-all active:scale-90 cursor-pointer shrink-0"
              title={isDarkActive ? 'Ganti ke Mode Terang' : 'Ganti ke Dark Mode'}
              aria-label="Toggle Dark Mode"
            >
              <span key={isDarkActive ? 'moon' : 'sun'} className="animate-theme-pop inline-flex items-center justify-center">
                {isDarkActive ? (
                  <Moon size={16} className="text-indigo-600" />
                ) : (
                  <Sun size={16} className="text-amber-500" />
                )}
              </span>
              <span className="hidden lg:inline">{isDarkActive ? 'Gelap' : 'Terang'}</span>
            </button>

            <button
              type="button"
              onClick={() => setShowAppearanceModal(true)}
              className="flex items-center justify-center p-2 min-h-[38px] min-w-[38px] rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 hover:text-indigo-600 shadow-2xs transition-all active:scale-90 cursor-pointer shrink-0"
              title="Pengaturan Tampilan, Kecerahan & Mode Nyaman Mata"
              aria-label="Pengaturan Tampilan"
            >
              <Sliders size={16} />
            </button>

            {/* Admin Internal Chat & Task Toggle Button */}
            <button
              type="button"
              onClick={() => setAdminChatOpen(prev => !prev)}
              className={`relative flex items-center justify-center gap-1.5 sm:gap-2 px-2.5 sm:px-3 py-2 min-h-[38px] min-w-[38px] rounded-xl border text-xs font-bold transition-all cursor-pointer select-none active:scale-95 shrink-0 ${
                adminChatOpen
                  ? 'bg-blue-600 text-white border-blue-600 shadow-sm'
                  : 'bg-white hover:bg-slate-50 text-slate-700 border-slate-200 hover:border-slate-300 shadow-2xs'
              }`}
              title="Chat & Tugas Khusus Admin"
              aria-label="Buka Chat & Tugas Admin"
            >
              <div className="relative flex items-center justify-center">
                <MessageSquare size={15} className={adminChatOpen ? 'text-white' : 'text-blue-600'} />
                {unreadChatCount > 0 && (
                  <span className="absolute -top-1.5 -right-1.5 w-2.5 h-2.5 bg-rose-500 rounded-full ring-2 ring-white animate-pulse" />
                )}
              </div>
              <span className="hidden sm:inline">Chat &amp; Tugas</span>

              {unreadChatCount > 0 && (
                <span className="bg-rose-500 text-white px-1.5 py-0.2 rounded-full text-[10px] font-black tracking-tight animate-bounce shadow-xs">
                  {unreadChatCount} baru
                </span>
              )}

              {pendingTaskCount > 0 && (
                <span className="bg-amber-500 text-slate-950 px-1.5 py-0.2 rounded-full text-[10px] font-black tracking-tight">
                  {pendingTaskCount} To-Do
                </span>
              )}
            </button>

            <div className="w-8 h-8 rounded-full bg-blue-700 flex items-center justify-center text-white text-xs font-bold">
              {user?.name?.[0]?.toUpperCase()}
            </div>
          </div>
        </header>

        {/* Page content */}
        <main className="flex-1 min-w-0 flex flex-col min-h-0 safe-bottom">
          <ErrorBoundary resetKey={activeTab}>

          {/* Dashboard overview */}
          {activeTab === 'dashboard' && (
            <div className="p-4 md:p-6 space-y-4 md:space-y-6 overflow-y-auto">
              {/* Stats grid */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                {[
                  { label: 'Total Jemaat',    value: stats.totalMembers,    sub: 'Jemaat terdaftar', color: 'text-blue-700',   bg: 'bg-blue-50',   border: 'border-blue-200',   icon: Users, tab: 'jemaat' },
                  { label: 'Komsel Aktif',    value: stats.totalKomsel,     sub: 'Kelompok sel',     color: 'text-emerald-700', bg: 'bg-emerald-50', border: 'border-emerald-200', icon: Group, tab: 'komsel' },
                  { label: 'Pending Approval',value: stats.pendingApprovals,sub: 'Menunggu konfirmasi', color: 'text-orange-700', bg: 'bg-orange-50', border: 'border-orange-200', icon: ClipboardCheck, tab: 'pendingApprovals' },
                  { 
                    label: 'Absensi Hari Ini',
                    value: stats.todayAttendance, 
                    sub: stats.todayKomisiAttendance > 0 
                      ? `Umum: ${stats.todayAttendance} • Komisi: ${stats.todayKomisiAttendance} (Total ${stats.totalTodayAttendance || (stats.todayAttendance + stats.todayKomisiAttendance)})`
                      : 'Ibadah Umum', 
                    color: 'text-purple-700', 
                    bg: 'bg-purple-50', 
                    border: 'border-purple-200', 
                    icon: CalendarCheck, 
                    tab: 'absensi' 
                  },
                ].map(s => (
                  <div 
                    key={s.label} 
                    onClick={() => s.tab && setActiveTab(s.tab)}
                    className={`${s.bg} border ${s.border} rounded-2xl p-5 cursor-pointer hover:shadow-md transition-all active:scale-[0.99] flex flex-col justify-between`}
                    title="Klik untuk membuka menu terkait"
                  >
                    <div>
                      <div className="flex items-center justify-between mb-3">
                        <p className="text-xs font-semibold text-gray-600">{s.label}</p>
                        <s.icon size={16} className={s.color} />
                      </div>
                      <p className={`text-3xl font-bold ${s.color}`}>{s.value}</p>
                    </div>
                    {s.sub && (
                      <p className="text-[11px] text-gray-500 mt-2 font-medium truncate" title={s.sub}>
                        {s.sub}
                      </p>
                    )}
                  </div>
                ))}
              </div>

              {/* Welcome message */}
              <div className="bg-gradient-to-r from-blue-700 to-indigo-700 rounded-2xl p-6 text-white">
                <h2 className="text-lg font-bold mb-1">Selamat datang, {user?.name} 👋</h2>
                <p className="text-blue-200 text-sm">
                  {isSuperAdmin
                    ? 'Anda login sebagai Super Admin dengan akses penuh ke semua fitur.'
                    : 'Anda login sebagai Admin. Menu tampil sesuai permissions yang diberikan Super Admin.'}
                </p>
              </div>

              {/* Quick nav */}
              <div>
                <h3 className="text-sm font-semibold text-gray-500 uppercase tracking-widest mb-3">Akses Cepat</h3>
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
                  {navItems.filter(n => n.key !== 'dashboard').map(item => {
                    const Icon = NAV_ICONS[item.key] ?? LayoutDashboard;
                    return (
                      <button key={item.key} onClick={() => setActiveTab(item.key)}
                        className="flex items-center gap-2.5 sm:gap-3 bg-white border border-gray-100 rounded-xl px-3.5 sm:px-4 py-3 min-h-[48px] text-xs sm:text-sm font-medium text-gray-700 hover:border-blue-200 hover:bg-blue-50 hover:text-blue-700 active:scale-[0.98] transition-all shadow-sm text-left">
                        <Icon size={18} className="text-blue-600 flex-shrink-0" />
                        <span className="truncate">{item.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Birthday section */}
              {(() => {
                const withBirthday = members
                  .map(m => ({ ...m, bday: birthdayInfo(m.birthDate) }))
                  .filter(m => m.bday && m.bday.daysUntil <= 30)
                  .sort((a, b) => a.bday!.daysUntil - b.bday!.daysUntil);

                const todayBdays = withBirthday.filter(m => m.bday!.daysUntil === 0);
                const upcomingBdays = withBirthday.filter(m => m.bday!.daysUntil > 0);

                if (withBirthday.length === 0) return null;

                return (
                  <div className="space-y-3">
                    <h3 className="text-sm font-semibold text-gray-500 uppercase tracking-widest flex items-center gap-2">
                      <Cake size={16} className="text-pink-500" /> Ulang Tahun
                    </h3>

                    {/* Today */}
                    {todayBdays.length > 0 && (
                      <div className="bg-gradient-to-r from-pink-500 to-rose-500 rounded-2xl p-5 text-white shadow-sm">
                        <div className="flex items-center gap-2 mb-3">
                          <Gift size={18} />
                          <span className="font-bold text-sm">Ulang Tahun Hari Ini 🎉</span>
                        </div>
                        <div className="flex flex-wrap gap-2.5">
                          {todayBdays.map(m => {
                            const age = m.bday!.age;
                            const initials = m.name.split(' ').slice(0,2).map((w: string) => w[0]).join('').toUpperCase();
                            const primaryPhone = (m.phones && m.phones[0]) || m.phone;
                            const waLink = primaryPhone ? `https://wa.me/${primaryPhone.replace(/\D/g, '').replace(/^0/, '62')}?text=${encodeURIComponent(`Selamat Ulang Tahun yang ke-${age} untuk ${m.name}! Kiranya Tuhan Yesus senantiasa memberkati, memberikan kesehatan, dan sukacita yang melimpah. 🎂🎉`)}` : null;

                            return (
                              <div key={m.id} className="flex items-center justify-between gap-3 bg-white/20 backdrop-blur-sm rounded-xl px-3.5 py-2.5 border border-white/20">
                                <div className="flex items-center gap-2.5">
                                  <div className="w-8 h-8 rounded-full bg-white/30 flex items-center justify-center text-xs font-bold">{initials}</div>
                                  <div>
                                    <p className="text-sm font-semibold leading-tight">{m.name}</p>
                                    <p className="text-xs text-white/90">Usia {age} tahun 🎂</p>
                                  </div>
                                </div>
                                {waLink && (
                                  <a
                                    href={waLink}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    title="Kirim Ucapan WA"
                                    className="p-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-600 text-white transition-all text-xs flex items-center gap-1 active:scale-95"
                                  >
                                    <Phone size={12} /> <span className="hidden sm:inline">Ucapan WA</span>
                                  </a>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {/* Upcoming */}
                    {upcomingBdays.length > 0 && (
                      <div className="bg-white border border-gray-100 rounded-2xl overflow-hidden shadow-sm">
                        <div className="px-5 py-3 border-b border-gray-50 flex items-center gap-2">
                          <Cake size={15} className="text-pink-400" />
                          <span className="text-sm font-semibold text-gray-700">30 Hari ke Depan</span>
                          <span className="ml-auto bg-pink-100 text-pink-700 text-xs font-bold px-2 py-0.5 rounded-full">{upcomingBdays.length} orang</span>
                        </div>
                        <div className="divide-y divide-gray-50 max-h-64 overflow-y-auto">
                          {upcomingBdays.map(m => {
                            const birth = parseLocalDate(m.birthDate);
                            const nextAge = m.bday!.turningAge;
                            const initials = m.name.split(' ').slice(0,2).map((w: string) => w[0]).join('').toUpperCase();
                            const dateStr = birth ? `${birth.getDate()} ${MONTHS_ID[birth.getMonth()]}` : m.birthDate;
                            const urgent = m.bday!.daysUntil <= 7;
                            const primaryPhone = (m.phones && m.phones[0]) || m.phone;
                            const waLink = primaryPhone ? `https://wa.me/${primaryPhone.replace(/\D/g, '').replace(/^0/, '62')}?text=${encodeURIComponent(`Selamat mendahului Ulang Tahun untuk ${m.name}! Kiranya Tuhan senantiasa memberkati. 🎂🎉`)}` : null;

                            return (
                              <div key={m.id} className="flex items-center gap-3 px-5 py-3 hover:bg-gray-50 transition-colors">
                                <div className={`w-9 h-9 rounded-full flex items-center justify-center text-xs font-bold flex-shrink-0 ${urgent ? 'bg-pink-100 text-pink-700' : 'bg-gray-100 text-gray-600'}`}>
                                  {initials}
                                </div>
                                <div className="flex-1 min-w-0">
                                  <p className="text-sm font-medium text-gray-900 truncate">{m.name}</p>
                                  <p className="text-xs text-gray-400">{dateStr} · Usia {nextAge} tahun</p>
                                </div>
                                <div className={`text-right flex-shrink-0 ${urgent ? 'text-pink-600' : 'text-gray-400'}`}>
                                  <p className="text-xs font-semibold">{m.bday!.daysUntil} hari lagi</p>
                                  {urgent && <p className="text-xs font-bold text-pink-600">⚡ Segera</p>}
                                </div>
                                {waLink && (
                                  <a
                                    href={waLink}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    title="Kirim pesan WA"
                                    className="p-1.5 rounded-lg text-emerald-600 hover:bg-emerald-50 transition-colors flex-shrink-0"
                                  >
                                    <Phone size={14} />
                                  </a>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* Wedding Anniversary section */}
              {(() => {
                const anniversaries = getWeddingAnniversaries(members);
                const todayAnniversaries = anniversaries.filter(a => a.isToday);
                const upcomingAnniversaries = anniversaries.filter(a => !a.isToday);

                if (anniversaries.length === 0) return null;

                return (
                  <div className="space-y-3">
                    <h3 className="text-sm font-semibold text-gray-500 uppercase tracking-widest flex items-center gap-2">
                      <HeartHandshake size={16} className="text-rose-500" /> Wedding Anniversary
                    </h3>

                    {/* Today Announcement */}
                    {todayAnniversaries.length > 0 && (
                      <div className="bg-gradient-to-r from-rose-500 via-pink-500 to-amber-500 rounded-2xl p-5 text-white shadow-sm">
                        <div className="flex items-center gap-2 mb-3">
                          <HeartHandshake size={20} className="animate-pulse" />
                          <span className="font-bold text-sm">Wedding Anniversary Hari Ini 🎉</span>
                        </div>
                        <div className="grid gap-2.5 sm:grid-cols-2">
                          {todayAnniversaries.map(a => {
                            const primaryPhone = a.phones[0];
                            const waLink = primaryPhone ? `https://wa.me/${primaryPhone.replace(/\D/g, '').replace(/^0/, '62')}?text=${encodeURIComponent(`Selamat Ulang Tahun Pernikahan ke-${a.years} untuk ${a.names}! Kiranya Tuhan Yesus senantiasa memberkati, menjaga, dan memelihara cinta serta damai sejahtera dalam keluarga. 🎉💍`)}` : null;

                            return (
                              <div key={a.key} className="flex items-center justify-between gap-3 bg-white/20 backdrop-blur-sm rounded-xl p-3 border border-white/20">
                                <div className="flex items-center gap-2.5 min-w-0">
                                  <div className="w-9 h-9 rounded-full bg-white/30 flex items-center justify-center flex-shrink-0 text-white">
                                    <Heart size={16} className="fill-white" />
                                  </div>
                                  <div className="min-w-0">
                                    <p className="text-sm font-bold leading-tight truncate">{a.names}</p>
                                    <p className="text-xs text-white/90">Anniversary ke-{a.years} Tahun 💍</p>
                                  </div>
                                </div>
                                {waLink && (
                                  <a
                                    href={waLink}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    title="Kirim Ucapan via WhatsApp"
                                    className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-semibold shadow-xs flex-shrink-0 transition-transform active:scale-95"
                                  >
                                    <Phone size={12} /> <span className="hidden sm:inline">Ucapan WA</span>
                                  </a>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {/* Upcoming 30 Days */}
                    {upcomingAnniversaries.length > 0 && (
                      <div className="bg-white border border-gray-100 rounded-2xl overflow-hidden shadow-sm">
                        <div className="px-5 py-3 border-b border-gray-50 flex items-center gap-2">
                          <HeartHandshake size={15} className="text-rose-400" />
                          <span className="text-sm font-semibold text-gray-700">30 Hari ke Depan</span>
                          <span className="ml-auto bg-rose-100 text-rose-700 text-xs font-bold px-2 py-0.5 rounded-full">{upcomingAnniversaries.length} pasangan</span>
                        </div>
                        <div className="divide-y divide-gray-50 max-h-64 overflow-y-auto">
                          {upcomingAnniversaries.map(a => {
                            const mDate = parseLocalDate(a.marriageDate);
                            const dateStr = mDate ? `${mDate.getDate()} ${MONTHS_ID[mDate.getMonth()]}` : a.marriageDate;
                            const urgent = a.daysUntil <= 7;
                            const primaryPhone = a.phones[0];
                            const waLink = primaryPhone ? `https://wa.me/${primaryPhone.replace(/\D/g, '').replace(/^0/, '62')}?text=${encodeURIComponent(`Selamat mendahului untuk Ulang Tahun Pernikahan ke-${a.years} untuk ${a.names}! Kiranya kasih dan berkat Tuhan senantiasa menyertai. 🎉💍`)}` : null;

                            return (
                              <div key={a.key} className="flex items-center gap-3 px-5 py-3 hover:bg-gray-50 transition-colors">
                                <div className={`w-9 h-9 rounded-full flex items-center justify-center flex-shrink-0 ${urgent ? 'bg-rose-100 text-rose-700' : 'bg-pink-50 text-pink-600'}`}>
                                  <HeartHandshake size={16} />
                                </div>
                                <div className="flex-1 min-w-0">
                                  <p className="text-sm font-medium text-gray-900 truncate">{a.names}</p>
                                  <p className="text-xs text-gray-400">{dateStr} · Menuju {a.years} tahun</p>
                                </div>
                                <div className={`text-right flex-shrink-0 ${urgent ? 'text-rose-600' : 'text-gray-400'}`}>
                                  <p className="text-xs font-semibold">{a.daysUntil} hari lagi</p>
                                  {urgent && <p className="text-xs font-bold text-rose-600">⚡ Segera</p>}
                                </div>
                                {waLink && (
                                  <a
                                    href={waLink}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    title="Kirim pesan WA"
                                    className="p-1.5 rounded-lg text-emerald-600 hover:bg-emerald-50 transition-colors flex-shrink-0"
                                  >
                                    <Phone size={14} />
                                  </a>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })()}

              {!isSuperAdmin && (
                <Alert severity="info">
                  Beberapa menu mungkin tidak terlihat karena terbatas oleh permissions. Hubungi Super Admin untuk perubahan akses.
                </Alert>
              )}
            </div>
          )}

          {activeTab === 'userManagement'   && <div className="overflow-y-auto"><div className="p-4 md:p-6"><UserManagement /></div></div>}
          {activeTab === 'pendingApprovals' && <div className="overflow-y-auto"><div className="p-4 md:p-6"><PendingApprovals onApprovalChange={loadStats} /></div></div>}
          {activeTab === 'activityLog'      && <div className="overflow-y-auto"><div className="p-4 md:p-6"><ActivityLogManagement /></div></div>}
          {activeTab === 'jemaat'           && <div className="overflow-y-auto"><div className="p-4 md:p-6"><CongregationManagement /></div></div>}

          {activeTab === 'absensi'          && <div className="overflow-y-auto"><div className="p-4 md:p-6"><AttendanceManagement /></div></div>}
          {activeTab === 'komsel'           && <div className="overflow-y-auto"><div className="p-4 md:p-6"><KomselManagement /></div></div>}
          {(activeTab === 'keuangan' || activeTab === 'kasBank' || activeTab === 'generalLedger' || activeTab === 'pattyCash' || activeTab === 'kasKecil' || activeTab === 'laporanKeuangan') && (
            <div className="overflow-y-auto">
              <div className="p-2 sm:p-4 md:p-6">
                <FinanceManagement subTab={activeTab === 'keuangan' ? 'kasBank' : activeTab} />
              </div>
            </div>
          )}
          {activeTab === 'inventaris'       && <div className="overflow-y-auto"><div className="p-4 md:p-6"><InventoryManagement /></div></div>}
          {activeTab === 'pelayan'          && <PelayanManagement />}
          {activeTab === 'pengumuman'       && <div className="overflow-y-auto"><div className="p-4 md:p-6"><AnnouncementManagement /></div></div>}
          {activeTab === 'blastWa'          && <div className="overflow-y-auto"><div className="p-4 md:p-6"><WaBlastManagement /></div></div>}
          {activeTab === 'galeri'           && <div className="overflow-y-auto"><div className="p-4 md:p-6"><GalleryManagement /></div></div>}
          {activeTab === 'komisi'           && <div className="overflow-y-auto"><div className="p-4 md:p-6"><KomisiManagement /></div></div>}
          {activeTab === 'jadwal'           && <ScheduleManagement />}
          {activeTab === 'tim'              && <div className="overflow-y-auto"><div className="p-4 md:p-6"><TeamManagement /></div></div>}
          {activeTab === 'registrasi'       && <div className="overflow-y-auto"><div className="p-4 md:p-6"><RegistrationManagement /></div></div>}
          </ErrorBoundary>
        </main>
      </div>

      {/* ── Admin Chat & Task Drawer ── */}
      <AdminChatDrawer
        isOpen={adminChatOpen}
        onClose={() => setAdminChatOpen(false)}
        onOpen={() => setAdminChatOpen(true)}
        pendingTaskCountChange={handlePendingTaskCountChange}
        unreadCountChange={handleUnreadChatCountChange}
      />

      {/* ── Pengaturan Profil & Tampilan (Gen-Z Dark Mode + Brightness + Eye Care) ── */}
      {showAppearanceModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4"
          onClick={() => setShowAppearanceModal(false)}
        >
          <div
            className="bg-white rounded-3xl shadow-2xl w-full max-w-md overflow-hidden border border-slate-200 animate-theme-pop"
            onClick={e => e.stopPropagation()}
          >
            {/* Header */}
            <div className="bg-gradient-to-r from-indigo-600 via-purple-600 to-blue-600 px-6 py-5 text-white flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="w-11 h-11 rounded-2xl bg-white/20 backdrop-blur-xs flex items-center justify-center font-black text-base">
                  {(user?.name || 'A').slice(0, 2).toUpperCase()}
                </div>
                <div>
                  <h3 className="text-sm font-bold leading-tight">{user?.name || 'Admin'}</h3>
                  <p className="text-xs text-white/80">{isSuperAdmin ? 'Super Admin' : 'Admin'} • Pengaturan Tampilan</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowAppearanceModal(false)}
                className="p-1.5 rounded-xl bg-white/15 hover:bg-white/25 transition-colors cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>

            <div className="p-5 space-y-5">
              {/* Theme Mode Selector */}
              <div>
                <label className="text-xs font-bold text-slate-500 uppercase tracking-wider block mb-2.5">
                  Mode Tampilan
                </label>
                <div className="grid grid-cols-2 gap-2.5">
                  {[
                    { id: 'light', label: 'Terang', desc: 'Cerah & bersih', icon: Sun, color: 'text-amber-500' },
                    { id: 'dark', label: 'Dark Mode', desc: 'Gelap ala Gen-Z', icon: Moon, color: 'text-indigo-600' },
                    { id: 'dim', label: 'Redup (Dim)', desc: 'Kontras lembut', icon: Sparkles, color: 'text-purple-600' },
                    { id: 'auto', label: 'Otomatis', desc: 'Ikuti device', icon: Monitor, color: 'text-blue-600' },
                  ].map(opt => {
                    const IconComp = opt.icon;
                    const active = themeMode === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setThemeMode(opt.id as any)}
                        className={`flex items-center gap-3 p-3 rounded-2xl border-2 text-left transition-all active:scale-95 cursor-pointer ${
                          active
                            ? 'border-indigo-600 bg-indigo-50/70 shadow-xs'
                            : 'border-slate-200 hover:border-slate-300 bg-white'
                        }`}
                      >
                        <div className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${active ? 'bg-indigo-600 text-white animate-theme-pop' : 'bg-slate-100 ' + opt.color}`}>
                          <IconComp size={18} />
                        </div>
                        <div className="min-w-0">
                          <div className="text-xs font-bold text-slate-900">{opt.label}</div>
                          <div className="text-[10px] text-slate-500 truncate">{opt.desc}</div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Brightness Slider */}
              <div className="bg-slate-50 rounded-2xl p-4 border border-slate-200/80 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-700 flex items-center gap-1.5">
                    <Sun size={14} className="text-amber-500" />
                    Kecerahan Layar
                  </span>
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-mono font-bold text-indigo-700 bg-indigo-50 px-2 py-0.5 rounded-lg">
                      {brightness}%
                    </span>
                    {brightness !== 100 && (
                      <button
                        type="button"
                        onClick={() => setBrightness(100)}
                        className="text-[10px] font-semibold text-slate-500 hover:text-indigo-600 underline cursor-pointer"
                      >
                        Reset
                      </button>
                    )}
                  </div>
                </div>
                <input
                  type="range"
                  min={80}
                  max={115}
                  step={1}
                  value={brightness}
                  onChange={e => setBrightness(Number(e.target.value))}
                  className="w-full accent-indigo-600 cursor-pointer"
                />
                <div className="flex justify-between text-[10px] text-slate-400 font-medium">
                  <span>Lebih Redup (80%)</span>
                  <span>Normal (100%)</span>
                  <span>Lebih Terang (115%)</span>
                </div>
              </div>

              {/* Warm Eye-Comfort Toggle */}
              <div
                onClick={() => setWarmMode(prev => !prev)}
                className="flex items-center justify-between p-4 rounded-2xl bg-amber-50/60 border border-amber-200/80 cursor-pointer hover:bg-amber-50 transition-colors"
              >
                <div className="flex items-center gap-3">
                  <div className="w-9 h-9 rounded-xl bg-amber-100 text-amber-700 flex items-center justify-center shrink-0">
                    <Eye size={17} />
                  </div>
                  <div>
                    <div className="text-xs font-bold text-slate-900">Mode Nyaman Mata (Warm)</div>
                    <div className="text-[11px] text-slate-500">Kurangi cahaya biru agar mata tidak cepat lelah</div>
                  </div>
                </div>
                <div className={`w-11 h-6 rounded-full p-0.5 transition-colors duration-300 ${warmMode ? 'bg-amber-500' : 'bg-slate-300'}`}>
                  <div className={`w-5 h-5 rounded-full bg-white shadow-sm transition-transform duration-300 ${warmMode ? 'translate-x-5' : 'translate-x-0'}`} />
                </div>
              </div>
            </div>

            <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-100 flex justify-end">
              <button
                type="button"
                onClick={() => setShowAppearanceModal(false)}
                className="px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold shadow-xs transition-all active:scale-95 cursor-pointer"
              >
                Selesai
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
