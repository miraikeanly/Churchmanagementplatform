import { useState, useEffect, useMemo } from 'react';
import { EdgeKV as supabaseAdmin } from '../../../lib/edgeKvClient';
import { api } from '../../../lib/api';
import { useAuth } from '../../contexts/AuthContext';
import { trackActivity } from '../../../lib/auditLogger';
import {
  Send, Users, Search, CheckSquare, Square, Loader2, CheckCircle2,
  AlertTriangle, MessageSquare, Clock, RefreshCw, X, Sparkles, Megaphone,
  Wifi, WifiOff, StopCircle, Trash2, Settings, Globe
} from 'lucide-react';

const KV = 'kv_store_561004a0';

interface BlastMember {
  id: string;
  name: string;
  nickname?: string;
  phone: string;
  status?: string;
  pksName?: string;
}

interface BlastJob {
  id: string;
  message: string;
  recipients: Array<{ id: string; name: string; phone: string }>;
  status: 'queued' | 'processing' | 'completed' | 'failed' | 'cancelled';
  sentCount: number;
  failedCount: number;
  totalCount: number;
  failedItems?: Array<{ name: string; phone: string; reason: string }>;
  createdAt: string;
  createdBy?: string;
  startedAt?: string;
  completedAt?: string;
}

interface BotStatus {
  connected: boolean;
  phone?: string;
  updatedAt?: string;
}

interface AnnouncementItem {
  id: string;
  title: string;
  description: string;
  active: boolean;
}

function normalizePhoneDisplay(raw: string): string {
  const cleaned = String(raw || '').replace(/[^0-9]/g, '');
  if (!cleaned) return '';
  if (cleaned.startsWith('0')) return '62' + cleaned.slice(1);
  return cleaned;
}

export default function WaBlastManagement() {
  const { user } = useAuth();
  const [members, setMembers] = useState<BlastMember[]>([]);
  const [noPhoneCount, setNoPhoneCount] = useState(0);
  const [announcements, setAnnouncements] = useState<AnnouncementItem[]>([]);
  const [jobs, setJobs] = useState<BlastJob[]>([]);
  const [botStatus, setBotStatus] = useState<BotStatus | null>(null);
  const [loading, setLoading] = useState(true);

  const [message, setMessage] = useState('');
  const [sendMode, setSendMode] = useState<'all' | 'custom'>('all');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState('');
  const [pksFilter, setPksFilter] = useState<string>('all');
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Cloud API Config (for 100% automatic web sending without terminal)
  const [showSettings, setShowSettings] = useState(false);
  const [waProvider, setWaProvider] = useState<'fonnte' | 'wablas' | 'custom' | 'bot'>('fonnte');
  const [waToken, setWaToken] = useState('');
  const [waCustomUrl, setWaCustomUrl] = useState('');
  const [savingConfig, setSavingConfig] = useState(false);

  const canSend =
    user?.role === 'super_admin' ||
    Boolean(user?.permissions?.editPengumuman || user?.permissions?.viewPengumuman);

  const loadAll = async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const [{ data: d1 }, { data: d2 }, { data: jobRows }, { data: statusRow }, { data: annRows }, { data: cfgRow }] =
        await Promise.all([
          supabaseAdmin.from(KV).select('key,value').like('key', 'congregation:member:%'),
          supabaseAdmin.from(KV).select('key,value').like('key', 'member:%'),
          supabaseAdmin.from(KV).select('key,value').like('key', 'wa_blast:job:%'),
          supabaseAdmin.from(KV).select('value').eq('key', 'wa_blast:bot_status').maybeSingle(),
          supabaseAdmin.from(KV).select('key,value').like('key', 'announcement:%'),
          supabaseAdmin.from(KV).select('value').eq('key', 'wa_blast:config').maybeSingle(),
        ]);

      const byId = new Map<string, BlastMember>();
      let withoutPhone = 0;
      for (const r of [...(d2 || []), ...(d1 || [])]) {
        const v = r.value as any;
        if (!v?.name) continue;
        const id = v.id || r.key;
        const rawPhone =
          v.phone ||
          (Array.isArray(v.phones) && v.phones.length > 0 ? v.phones[0] : '');
        const norm = normalizePhoneDisplay(rawPhone);
        if (!norm || norm.length < 9) {
          if (!byId.has(id)) withoutPhone++;
          continue;
        }
        byId.set(id, {
          id,
          name: v.name,
          nickname: v.nickname,
          phone: norm,
          status: v.status,
          pksName: v.pksName,
        });
      }

      const list = Array.from(byId.values()).sort((a, b) => a.name.localeCompare(b.name, 'id'));
      setMembers(list);
      setNoPhoneCount(withoutPhone);

      // Default select all on first load
      setSelectedIds(prev => (prev.size === 0 && list.length > 0 ? new Set(list.map(m => m.id)) : prev));

      const jobList: BlastJob[] = (jobRows || [])
        .map((r: any) => r.value as BlastJob)
        .filter((j: any) => j?.id)
        .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
      setJobs(jobList);

      if (statusRow?.value) {
        setBotStatus(statusRow.value as BotStatus);
      }

      if (cfgRow?.value) {
        const c = cfgRow.value as any;
        if (c.provider) setWaProvider(c.provider);
        if (c.apiToken !== undefined) setWaToken(c.apiToken);
        if (c.customUrl !== undefined) setWaCustomUrl(c.customUrl);
      }

      const annList: AnnouncementItem[] = (annRows || [])
        .map((r: any) => r.value as AnnouncementItem)
        .filter((a: any) => a?.title && a?.active);
      setAnnouncements(annList);
    } catch (e: any) {
      console.error('Failed to load WA Blast data:', e);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  // Poll every 2.5s while a job is queued or processing
  const hasActiveJob = useMemo(
    () => jobs.some(j => j.status === 'queued' || j.status === 'processing'),
    [jobs]
  );

  useEffect(() => {
    if (!hasActiveJob) return;
    const t = setInterval(() => loadAll(true), 2500);
    return () => clearInterval(t);
  }, [hasActiveJob]);

  const pksOptions = useMemo(() => {
    const set = new Set<string>();
    members.forEach(m => {
      if (m.pksName) set.add(m.pksName);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'id'));
  }, [members]);

  const filteredMembers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return members.filter(m => {
      if (pksFilter !== 'all' && (m.pksName || '') !== pksFilter) return false;
      if (!q) return true;
      return (
        m.name.toLowerCase().includes(q) ||
        (m.nickname && m.nickname.toLowerCase().includes(q)) ||
        m.phone.includes(q)
      );
    });
  }, [members, search, pksFilter]);

  const targetRecipients = useMemo(() => {
    if (sendMode === 'all') return members;
    return members.filter(m => selectedIds.has(m.id));
  }, [sendMode, members, selectedIds]);

  const isBotOnline = useMemo(() => {
    if (!botStatus?.connected || !botStatus?.updatedAt) return false;
    const diffMs = Date.now() - new Date(botStatus.updatedAt).getTime();
    return diffMs < 3 * 60 * 1000; // heartbeat within 3 minutes
  }, [botStatus]);

  const toggleMember = (id: string) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectAllFiltered = () => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      filteredMembers.forEach(m => next.add(m.id));
      return next;
    });
  };

  const clearAllFiltered = () => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      filteredMembers.forEach(m => next.delete(m.id));
      return next;
    });
  };

  const handleSendBlast = async () => {
    if (!canSend) return;
    const trimmed = message.trim();
    if (!trimmed) {
      setNotice({ type: 'error', text: 'Isi pesan WhatsApp terlebih dahulu sebelum mengirim blast.' });
      return;
    }
    if (targetRecipients.length === 0) {
      setNotice({ type: 'error', text: 'Pilih minimal 1 nomor jemaat penerima blast.' });
      return;
    }

    const ok = window.confirm(
      `Kirim Blast WhatsApp ke ${targetRecipients.length} nomor jemaat?\n\nPreview pesan:\n"${trimmed.slice(0, 140)}${trimmed.length > 140 ? '...' : ''}"`
    );
    if (!ok) return;

    setSending(true);
    setNotice(null);
    try {
      const id = `blast_${Date.now()}`;
      const job: BlastJob = {
        id,
        message: trimmed,
        recipients: targetRecipients.map(m => ({ id: m.id, name: m.name, phone: m.phone })),
        status: 'queued',
        sentCount: 0,
        failedCount: 0,
        totalCount: targetRecipients.length,
        createdAt: new Date().toISOString(),
        createdBy: user?.name || user?.email || 'Admin',
      };

      await supabaseAdmin.from(KV).insert({
        key: `wa_blast:job:${id}`,
        value: job,
      });

      // Trigger direct serverless web send (no terminal needed if Cloud API is configured)
      const res: any = await api('/api/wa-blast/send', {
        method: 'POST',
        body: JSON.stringify({ jobId: id }),
      }).catch(() => ({ mode: 'queued_for_bot' }));

      await trackActivity(
        'CREATE_WA_BLAST',
        'Pengumuman',
        `Mengirim Blast WA ke ${targetRecipients.length} nomor jemaat`
      );

      if (res?.mode && res.mode !== 'queued_for_bot') {
        setNotice({
          type: 'success',
          text: `Blast WA selesai dikirim langsung dari web! (${res.sentCount || 0} terkirim${res.failedCount ? `, ${res.failedCount} gagal` : ''})`,
        });
      } else {
        setNotice({
          type: 'success',
          text: isBotOnline
            ? `Blast WA ke ${targetRecipients.length} nomor masuk antrean & sedang dikirim otomatis oleh Bot WA!`
            : `Blast WA ke ${targetRecipients.length} nomor tersimpan di antrean. Akan otomatis terkirim begitu Bot WA aktif (atau atur API Cloud di Pengaturan agar langsung terkirim tanpa terminal).`,
        });
      }
      await loadAll(true);
    } catch (err: any) {
      setNotice({ type: 'error', text: err?.message || 'Gagal membuat antrean Blast WA.' });
    } finally {
      setSending(false);
    }
  };

  const handleSaveConfig = async () => {
    setSavingConfig(true);
    try {
      await supabaseAdmin.from(KV).upsert({
        key: 'wa_blast:config',
        value: {
          provider: waProvider,
          apiToken: waToken.trim(),
          customUrl: waCustomUrl.trim(),
          updatedAt: new Date().toISOString(),
        },
        updated_at: new Date().toISOString(),
      });
      setShowSettings(false);
      setNotice({
        type: 'success',
        text: waProvider !== 'bot' && waToken.trim()
          ? `Pengaturan API Cloud (${waProvider.toUpperCase()}) tersimpan! Blast WA sekarang langsung terkirim dari web tanpa perlu buka terminal.`
          : 'Pengaturan mode Bot WA tersimpan.',
      });
    } catch (err: any) {
      setNotice({ type: 'error', text: err?.message || 'Gagal menyimpan pengaturan.' });
    } finally {
      setSavingConfig(false);
    }
  };

  const handleCancelJob = async (job: BlastJob) => {
    if (!window.confirm('Batalkan pengiriman Blast WA yang sedang berjalan?')) return;
    await supabaseAdmin
      .from(KV)
      .update({ value: { ...job, status: 'cancelled', completedAt: new Date().toISOString() } })
      .eq('key', `wa_blast:job:${job.id}`);
    await loadAll(true);
  };

  const handleDeleteJob = async (jobId: string) => {
    await supabaseAdmin.from(KV).delete().eq('key', `wa_blast:job:${jobId}`);
    setJobs(prev => prev.filter(j => j.id !== jobId));
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20 text-gray-400">
        <Loader2 size={26} className="animate-spin mr-3" /> Memuat data jemaat & WA Blast...
      </div>
    );
  }

  return (
    <div className="space-y-5 max-w-6xl mx-auto">
      {/* Header & Bot Status */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-gray-900 flex items-center gap-2">
            <MessageSquare size={22} className="text-emerald-600" />
            <span>Blast WhatsApp Jemaat</span>
          </h2>
          <p className="text-sm text-gray-500 mt-0.5">
            Kirim pengumuman atau pesan custom otomatis ke seluruh nomor jemaat atau pilihan tertentu
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {waProvider !== 'bot' && waToken.trim() ? (
            <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl text-xs font-bold border bg-emerald-50 text-emerald-800 border-emerald-200">
              <Globe size={14} className="text-emerald-600" />
              <span>Auto Web API ({waProvider.toUpperCase()}) Aktif · Tanpa Terminal</span>
            </div>
          ) : (
            <div
              className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-xl text-xs font-bold border ${
                isBotOnline
                  ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                  : 'bg-amber-50 text-amber-800 border-amber-200'
              }`}
            >
              {isBotOnline ? <Wifi size={14} className="text-emerald-600" /> : <WifiOff size={14} className="text-amber-600" />}
              <span>{isBotOnline ? 'Bot WA Terhubung' : 'Bot WA Offline (Perlu API / Bot)'}</span>
            </div>
          )}
          <button
            type="button"
            onClick={() => setShowSettings(s => !s)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-gray-200 bg-white hover:bg-gray-50 text-xs font-bold text-gray-700 cursor-pointer"
            title="Atur Pengiriman Otomatis Tanpa Terminal"
          >
            <Settings size={14} className="text-blue-600" />
            <span>Pengaturan API</span>
          </button>
          <button
            type="button"
            onClick={() => loadAll(false)}
            className="p-2 rounded-xl border border-gray-200 bg-white hover:bg-gray-50 text-gray-600 cursor-pointer"
            title="Segarkan Data"
          >
            <RefreshCw size={15} />
          </button>
        </div>
      </div>

      {showSettings && (
        <div className="bg-blue-50/60 border border-blue-200 rounded-2xl p-4 sm:p-5 space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-sm font-bold text-blue-950">Pengaturan Kirim Otomatis dari Web (Tanpa Terminal)</h3>
              <p className="text-xs text-blue-800/80 mt-0.5">
                Masukkan Token API WhatsApp Gateway (misal Fonnte / Wablas) agar Blast WA langsung terkirim dari web server 24/7 tanpa perlu buka terminal.
              </p>
            </div>
            <button onClick={() => setShowSettings(false)} className="p-1 text-blue-700 hover:bg-blue-100 rounded-lg cursor-pointer">
              <X size={16} />
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="text-[11px] font-bold text-gray-700 block mb-1">Metode Pengiriman</label>
              <select
                value={waProvider}
                onChange={e => setWaProvider(e.target.value as any)}
                className="w-full px-3 py-2 text-xs border border-gray-200 rounded-xl bg-white"
              >
                <option value="fonnte">Fonnte API (Otomatis dari Web)</option>
                <option value="wablas">Wablas API (Otomatis dari Web)</option>
                <option value="custom">Custom Webhook API</option>
                <option value="bot">Bot WA Terminal / Railway</option>
              </select>
            </div>
            {waProvider !== 'bot' && (
              <div>
                <label className="text-[11px] font-bold text-gray-700 block mb-1">API Token / Key</label>
                <input
                  type="password"
                  value={waToken}
                  onChange={e => setWaToken(e.target.value)}
                  placeholder="Masukkan token API..."
                  className="w-full px-3 py-2 text-xs border border-gray-200 rounded-xl bg-white"
                />
              </div>
            )}
            {(waProvider === 'wablas' || waProvider === 'custom') && (
              <div>
                <label className="text-[11px] font-bold text-gray-700 block mb-1">Server / Webhook URL</label>
                <input
                  type="text"
                  value={waCustomUrl}
                  onChange={e => setWaCustomUrl(e.target.value)}
                  placeholder={waProvider === 'wablas' ? 'https://pati.wablas.com' : 'https://...'}
                  className="w-full px-3 py-2 text-xs border border-gray-200 rounded-xl bg-white"
                />
              </div>
            )}
          </div>
          <div className="flex justify-end">
            <button
              type="button"
              disabled={savingConfig}
              onClick={handleSaveConfig}
              className="px-4 py-2 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
            >
              {savingConfig ? 'Menyimpan...' : 'Simpan Pengaturan'}
            </button>
          </div>
        </div>
      )}

      {notice && (
        <div
          className={`px-4 py-3 rounded-xl text-xs sm:text-sm font-semibold flex items-center justify-between border ${
            notice.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-rose-50 border-rose-200 text-rose-800'
          }`}
        >
          <div className="flex items-center gap-2">
            {notice.type === 'success' ? <CheckCircle2 size={16} /> : <AlertTriangle size={16} />}
            <span>{notice.text}</span>
          </div>
          <button onClick={() => setNotice(null)} className="p-1 hover:opacity-70 cursor-pointer">
            <X size={14} />
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Left: Message Composer */}
        <div className="lg:col-span-5 space-y-4">
          <div className="bg-white border border-gray-200 rounded-2xl p-5 shadow-xs space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-gray-900 text-sm">1. Tulis Pesan Blast</h3>
              <button
                type="button"
                onClick={() => setMessage(m => (m ? `${m} {nama}` : 'Shalom {nama}, '))}
                className="inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-1 rounded-lg bg-blue-50 text-blue-700 hover:bg-blue-100 border border-blue-200 cursor-pointer"
                title="Sisipkan nama jemaat secara otomatis"
              >
                <Sparkles size={12} /> + Sisipkan {'{nama}'}
              </button>
            </div>

            {announcements.length > 0 && (
              <div>
                <label className="text-[11px] font-semibold text-gray-500 block mb-1">
                  Ambil Cepat dari Pengumuman Aktif (Opsional):
                </label>
                <select
                  defaultValue=""
                  onChange={e => {
                    const ann = announcements.find(a => a.id === e.target.value);
                    if (ann) {
                      setMessage(
                        `Shalom {nama},\n\n*${ann.title}*\n${ann.description || ''}\n\nTuhan Yesus memberkati 🙏`
                      );
                    }
                  }}
                  className="w-full px-3 py-2 text-xs border border-gray-200 rounded-xl bg-gray-50 text-gray-700 focus:outline-none focus:ring-2 focus:ring-blue-500"
                >
                  <option value="">-- Pilih Pengumuman untuk diisi otomatis --</option>
                  {announcements.map(a => (
                    <option key={a.id} value={a.id}>
                      {a.title}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div>
              <textarea
                rows={7}
                value={message}
                onChange={e => setMessage(e.target.value)}
                placeholder={`Shalom {nama},\n\nKami mengundang Bpk/Ibu/Sdr untuk hadir dalam...\n\nTuhan Yesus memberkati!`}
                className="w-full p-3.5 text-sm border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500 bg-gray-50/40 resize-y"
              />
              <p className="text-[11px] text-gray-400 mt-1">
                Tips: Gunakan <code className="bg-gray-100 px-1 rounded text-gray-700">{'{nama}'}</code> agar nama penerima otomatis terisi di setiap chat.
              </p>
            </div>

            <div className="pt-2 border-t border-gray-100 space-y-3">
              <div className="flex items-center justify-between text-xs">
                <span className="text-gray-500 font-medium">Target Penerima:</span>
                <span className="font-bold text-emerald-700 bg-emerald-50 px-2.5 py-0.5 rounded-full border border-emerald-200">
                  {targetRecipients.length} nomor WhatsApp
                </span>
              </div>

              <button
                type="button"
                disabled={!canSend || sending || targetRecipients.length === 0 || !message.trim()}
                onClick={handleSendBlast}
                className="w-full flex items-center justify-center gap-2 py-3 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm shadow-sm transition-all active:scale-[0.98] cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {sending ? <Loader2 size={17} className="animate-spin" /> : <Send size={17} />}
                <span>{sending ? 'Mengirim ke Antrean...' : `Kirim Blast WA (${targetRecipients.length} Nomor)`}</span>
              </button>
            </div>
          </div>
        </div>

        {/* Right: Recipient Selector */}
        <div className="lg:col-span-7 bg-white border border-gray-200 rounded-2xl p-5 shadow-xs flex flex-col max-h-[560px]">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-gray-100">
            <div>
              <h3 className="font-bold text-gray-900 text-sm">2. Pilih Penerima (Data Jemaat)</h3>
              <p className="text-[11px] text-gray-400">
                Total {members.length} jemaat punya nomor WA aktif
                {noPhoneCount > 0 ? ` (${noPhoneCount} belum ada no. HP)` : ''}
              </p>
            </div>

            <div className="flex bg-gray-100 rounded-xl p-1 text-xs font-bold">
              <button
                type="button"
                onClick={() => setSendMode('all')}
                className={`px-3 py-1.5 rounded-lg transition-all cursor-pointer ${
                  sendMode === 'all' ? 'bg-emerald-600 text-white shadow-xs' : 'text-gray-600 hover:text-gray-900'
                }`}
              >
                Semua Nomor ({members.length})
              </button>
              <button
                type="button"
                onClick={() => setSendMode('custom')}
                className={`px-3 py-1.5 rounded-lg transition-all cursor-pointer ${
                  sendMode === 'custom' ? 'bg-blue-600 text-white shadow-xs' : 'text-gray-600 hover:text-gray-900'
                }`}
              >
                Pilih Manual ({selectedIds.size})
              </button>
            </div>
          </div>

          {sendMode === 'all' ? (
            <div className="flex-1 flex flex-col items-center justify-center py-12 text-center px-4">
              <div className="w-14 h-14 rounded-2xl bg-emerald-50 text-emerald-600 flex items-center justify-center mb-3 border border-emerald-100">
                <Users size={28} />
              </div>
              <p className="font-bold text-gray-900 text-base">
                Semua {members.length} Nomor Jemaat Terpilih Otomatis
              </p>
              <p className="text-xs text-gray-500 max-w-md mt-1 leading-relaxed">
                Pesan akan dikirim otomatis ke seluruh jemaat yang memiliki nomor WhatsApp di Data Jemaat tanpa terkecuali.
              </p>
              <button
                type="button"
                onClick={() => setSendMode('custom')}
                className="mt-4 text-xs font-bold text-blue-600 hover:text-blue-700 hover:underline cursor-pointer"
              >
                Mau pilih / centang orang tertentu saja? Klik di sini →
              </button>
            </div>
          ) : (
            <>
              {/* Filter & Bulk check */}
              <div className="flex flex-wrap items-center gap-2 py-3 border-b border-gray-100">
                <div className="relative flex-1 min-w-[160px]">
                  <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
                  <input
                    value={search}
                    onChange={e => setSearch(e.target.value)}
                    placeholder="Cari nama atau no. WA..."
                    className="w-full pl-8 pr-3 py-1.5 text-xs border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
                {pksOptions.length > 0 && (
                  <select
                    value={pksFilter}
                    onChange={e => setPksFilter(e.target.value)}
                    className="px-2.5 py-1.5 text-xs border border-gray-200 rounded-xl bg-white text-gray-700"
                  >
                    <option value="all">Semua PKS</option>
                    {pksOptions.map(p => (
                      <option key={p} value={p}>PKS {p}</option>
                    ))}
                  </select>
                )}
                <button
                  type="button"
                  onClick={selectAllFiltered}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-bold rounded-xl bg-blue-50 text-blue-700 hover:bg-blue-100 cursor-pointer"
                >
                  <CheckSquare size={13} /> Pilih Semua
                </button>
                <button
                  type="button"
                  onClick={clearAllFiltered}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-bold rounded-xl bg-gray-100 text-gray-600 hover:bg-gray-200 cursor-pointer"
                >
                  <Square size={13} /> Hapus
                </button>
              </div>

              {/* Checklist */}
              <div className="flex-1 overflow-y-auto divide-y divide-gray-50 pr-1">
                {filteredMembers.length === 0 ? (
                  <div className="py-10 text-center text-xs text-gray-400">Tidak ada jemaat ditemukan</div>
                ) : (
                  filteredMembers.map(m => {
                    const checked = selectedIds.has(m.id);
                    return (
                      <div
                        key={m.id}
                        onClick={() => toggleMember(m.id)}
                        className={`flex items-center justify-between gap-3 py-2.5 px-2 rounded-xl cursor-pointer transition-colors ${
                          checked ? 'bg-emerald-50/60 hover:bg-emerald-50' : 'hover:bg-gray-50'
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div
                            className={`w-5 h-5 rounded-md border flex items-center justify-center shrink-0 ${
                              checked ? 'bg-emerald-600 border-emerald-600 text-white' : 'border-gray-300 bg-white'
                            }`}
                          >
                            {checked && <CheckSquare size={13} />}
                          </div>
                          <div className="min-w-0">
                            <p className="text-xs font-bold text-gray-900 truncate">{m.name}</p>
                            <div className="flex items-center gap-1.5 text-[10px] text-gray-500">
                              <span className="font-mono">+{m.phone}</span>
                              {m.pksName && (
                                <span className="bg-purple-50 text-purple-700 px-1.5 rounded font-medium">
                                  PKS {m.pksName}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </>
          )}
        </div>
      </div>

      {/* Blast History / Live Progress */}
      <div className="bg-white border border-gray-200 rounded-2xl p-5 shadow-xs space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="font-bold text-gray-900 text-sm flex items-center gap-2">
            <Clock size={16} className="text-blue-600" />
            <span>Riwayat &amp; Status Pengiriman Blast WA</span>
          </h3>
          {hasActiveJob && (
            <span className="text-xs font-bold text-blue-700 bg-blue-50 px-2.5 py-1 rounded-full animate-pulse">
              Sedang mengirim...
            </span>
          )}
        </div>

        {jobs.length === 0 ? (
          <p className="text-xs text-gray-400 py-6 text-center">Belum ada riwayat Blast WA.</p>
        ) : (
          <div className="space-y-2.5">
            {jobs.map(job => {
              const pct =
                job.totalCount > 0
                  ? Math.min(100, Math.round(((job.sentCount + job.failedCount) / job.totalCount) * 100))
                  : 0;
              return (
                <div key={job.id} className="border border-gray-100 rounded-xl p-3.5 bg-gray-50/50 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span
                        className={`text-[10px] font-bold px-2 py-0.5 rounded-full uppercase ${
                          job.status === 'completed'
                            ? 'bg-emerald-100 text-emerald-800'
                            : job.status === 'processing'
                            ? 'bg-blue-100 text-blue-800 animate-pulse'
                            : job.status === 'queued'
                            ? 'bg-amber-100 text-amber-800'
                            : 'bg-rose-100 text-rose-800'
                        }`}
                      >
                        {job.status === 'completed'
                          ? 'Selesai'
                          : job.status === 'processing'
                          ? 'Mengirim...'
                          : job.status === 'queued'
                          ? 'Dalam Antrean'
                          : 'Dibatalkan'}
                      </span>
                      <span className="text-xs text-gray-500">
                        {new Date(job.createdAt).toLocaleString('id-ID')} · oleh <strong>{job.createdBy || 'Admin'}</strong>
                      </span>
                    </div>

                    <div className="flex items-center gap-2 text-xs">
                      <span className="font-bold text-emerald-700">{job.sentCount} terkirim</span>
                      {job.failedCount > 0 && (
                        <span className="font-bold text-rose-600">{job.failedCount} gagal</span>
                      )}
                      <span className="text-gray-400">/ {job.totalCount}</span>
                      {(job.status === 'queued' || job.status === 'processing') && (
                        <button
                          type="button"
                          onClick={() => handleCancelJob(job)}
                          className="p-1 text-rose-600 hover:bg-rose-50 rounded-lg cursor-pointer"
                          title="Batalkan Blast"
                        >
                          <StopCircle size={15} />
                        </button>
                      )}
                      {(job.status === 'completed' || job.status === 'cancelled') && (
                        <button
                          type="button"
                          onClick={() => handleDeleteJob(job.id)}
                          className="p-1 text-gray-400 hover:text-rose-600 rounded-lg cursor-pointer"
                          title="Hapus Riwayat"
                        >
                          <Trash2 size={14} />
                        </button>
                      )}
                    </div>
                  </div>

                  <p className="text-xs text-gray-700 whitespace-pre-line line-clamp-2 bg-white p-2 rounded-lg border border-gray-100">
                    {job.message}
                  </p>

                  {(job.status === 'processing' || job.status === 'queued') && (
                    <div className="w-full h-1.5 bg-gray-200 rounded-full overflow-hidden">
                      <div
                        className="h-full bg-emerald-500 transition-all duration-300"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
