import sql from '../_lib/db.js';
import { requireUser } from '../_lib/guard.js';
import { sendJson, sendError, getBody, requireMethod } from '../_lib/http.js';

function normalizePhone(raw) {
  let cleaned = String(raw || '').replace(/[^0-9]/g, '');
  if (cleaned.startsWith('0')) cleaned = '62' + cleaned.slice(1);
  return cleaned;
}

export default async function handler(req, res) {
  if (!requireMethod(req, res, 'POST')) return;
  const user = await requireUser(req, res);
  if (!user) return;

  const { jobId } = getBody(req);
  if (!jobId) {
    return sendError(res, 400, 'jobId wajib diisi');
  }

  const jobKey = `wa_blast:job:${jobId}`;
  const [jobRows, cfgRows] = await Promise.all([
    sql`SELECT value FROM app_kv WHERE key = ${jobKey} LIMIT 1`,
    sql`SELECT value FROM app_kv WHERE key = 'wa_blast:config' LIMIT 1`,
  ]);

  const job = jobRows[0]?.value;
  if (!job) {
    return sendError(res, 404, 'Job Blast WA tidak ditemukan');
  }

  const cfg = cfgRows[0]?.value || {};
  const provider = cfg.provider || (process.env.FONNTE_TOKEN ? 'fonnte' : 'bot');
  const apiToken = cfg.apiToken || process.env.FONNTE_TOKEN || '';
  const customUrl = cfg.customUrl || '';

  if (provider === 'bot' || !apiToken) {
    return sendJson(res, 200, {
      success: true,
      mode: 'queued_for_bot',
      message: 'Job masuk antrean Bot WA Cloud',
    });
  }

  const recipients = Array.isArray(job.recipients) ? job.recipients : [];
  job.status = 'processing';
  job.startedAt = new Date().toISOString();
  job.sentCount = 0;
  job.failedCount = 0;
  job.failedItems = [];

  await sql`
    UPDATE app_kv SET value = ${JSON.stringify(job)}::jsonb, updated_at = NOW()
    WHERE key = ${jobKey}
  `;

  for (let i = 0; i < recipients.length; i++) {
    const r = recipients[i];
    const phone = normalizePhone(r.phone);
    if (!phone || phone.length < 9) {
      job.failedCount += 1;
      job.failedItems.push({ name: r.name, phone: r.phone, reason: 'Nomor tidak valid' });
      continue;
    }

    const text = String(job.message || '').replace(/\{nama\}/gi, r.name || 'Saudara/i');

    try {
      if (provider === 'fonnte') {
        const resp = await fetch('https://api.fonnte.com/send', {
          method: 'POST',
          headers: {
            Authorization: apiToken,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            target: phone,
            message: text,
            countryCode: '62',
          }),
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || data.status === false) {
          throw new Error(data.reason || data.detail || `HTTP ${resp.status}`);
        }
      } else if (provider === 'wablas') {
        const baseUrl = (customUrl || 'https://pati.wablas.com').replace(/\/$/, '');
        const resp = await fetch(`${baseUrl}/api/send-message`, {
          method: 'POST',
          headers: {
            Authorization: apiToken,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ phone, message: text }),
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || data.status === false) {
          throw new Error(data.message || `HTTP ${resp.status}`);
        }
      } else if (provider === 'custom' && customUrl) {
        const resp = await fetch(customUrl, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ phone, name: r.name, message: text }),
        });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      }
      job.sentCount += 1;
    } catch (err) {
      job.failedCount += 1;
      job.failedItems.push({ name: r.name, phone: r.phone, reason: err?.message || 'Gagal kirim' });
    }

    // Small delay between API calls
    if (i < recipients.length - 1) {
      await new Promise(resolve => setTimeout(resolve, 350));
    }
  }

  job.status = 'completed';
  job.completedAt = new Date().toISOString();
  await sql`
    UPDATE app_kv SET value = ${JSON.stringify(job)}::jsonb, updated_at = NOW()
    WHERE key = ${jobKey}
  `;

  return sendJson(res, 200, {
    success: true,
    mode: provider,
    sentCount: job.sentCount,
    failedCount: job.failedCount,
  });
}
