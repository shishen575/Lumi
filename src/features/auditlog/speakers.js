import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { collectTargets } from '../activity-roles/backfill.js';

const cell = (v) => { let t = String(v ?? ''); if (/^[=+\-@\t\r]/.test(t)) t = `'${t}`; return /[",\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
const jst = (t) => new Date(Number(t) + 9 * 3600_000).toISOString().replace('T', ' ').slice(0, 19);
const rmFile = (f) => { if (f) fs.rm(f, { force: true }, () => {}); };

/**
 * 選んだチャンネルで、期間のうちに、発言した人の一覧を、Discordの履歴から集める(保存はしない。メモリに、終わってから15分だけ残す)。
 * 人ごとに、新しい発言の内容も、少し残す(本文を読むには MESSAGE CONTENT INTENT が、いる。なくても、人と回数だけは、出る)。
 */
const MAX_SCAN = 600_000;     // 読むメッセージの数の上限
const MAX_MS = 15 * 60_000;   // 1回にかける時間の上限
const KEEP_MS = 15 * 60_000;  // 結果を残す時間(終わってから)
const CONCURRENCY = 3;
const MAX_MSGS = 5000;        // 内容を残す発言の数の上限(全体)
const PER_USER = 50;          // 1人あたり、内容を残す発言の数(新しい順)
const clip = (s, n) => (s.length > n ? `${s.slice(0, n)}…` : s);
const jobs = new Map();       // サーバーごとに、1つ

const snowflake = (ms) => String((BigInt(ms) - 1420070400000n) << 22n);

export const speakersJob = (g) => { const j = jobs.get(g); if (j?.finishedAt && Date.now() - j.finishedAt > KEEP_MS) { jobs.delete(g); return null; } return j ?? null; };
export const isCounting = (g) => jobs.get(g)?.status === 'running';
export function cancelSpeakers(g) { const j = jobs.get(g); if (j?.status === 'running') { j.cancel = true; return true; } return false; }

/** channelIds: 選んだチャンネルとカテゴリのID。カテゴリを選ぶと、中のチャンネルとスレッドも、読む */
export function startSpeakers(guild, { channelIds, from, to, by = null, targets = collectTargets }) {
  const g = guild.id; if (isCounting(g)) return null;
  const sel = new Set(channelIds);
  const old = jobs.get(g); if (old?.file) rmFile(old.file); // 前の結果の、ファイルを消す
  const file = path.join(os.tmpdir(), `lumi-speakers-${g}-${Date.now()}.csv`);
  try { fs.writeFileSync(file, '\uFEFF' + ['日時(日本時間)', '名前', 'ID', 'チャンネル', '内容', '添付ファイル', '返信', 'リンク'].map(cell).join(',') + '\r\n'); } catch { /* 書けなければ、全件CSVは、なし */ }
  const job = { file, rows: 0, channelIds: [...sel], from, to, by, status: 'running', total: 0, done: 0, scanned: 0, users: new Map(), keptMsgs: 0, timeline: [], msgsCut: false, truncated: null, startedAt: Date.now(), finishedAt: null, error: null, cancel: false };
  jobs.set(g, job);
  (async () => {
    try {
      const list = (await targets(guild)).filter((c) => sel.has(c.id) || sel.has(c.parentId) || sel.has(c.parent?.parentId));
      job.total = list.length; let next = 0; const deadline = job.startedAt + MAX_MS;
      const stop = () => job.cancel || job.truncated || Date.now() > deadline;
      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, list.length) }, async () => {
        while (next < list.length && !stop()) {
          const ch = list[next++]; let before = snowflake(to);
          try {
            for (;;) {
              if (stop()) break;
              const batch = await ch.messages.fetch({ limit: 100, cache: false, before });
              if (!batch.size) break;
              job.scanned += batch.size; let old = false;
              let out = '';
              for (const m of batch.values()) {
                if (m.createdTimestamp < from) { old = true; continue; }
                const a = m.author; if (!a) continue;
                const nm = m.member?.displayName ?? a.globalName ?? a.username;
                let u = job.users.get(a.id);
                if (!u) job.users.set(a.id, u = { id: a.id, name: nm === a.username ? `@${a.username}` : `${nm}(@${a.username})`, bot: !!a.bot, count: 0, first: m.createdTimestamp, last: m.createdTimestamp, channels: new Set(), msgs: [] });
                out += [jst(m.createdTimestamp), u.name, a.id, ch.name, m.content ?? '', [...(m.attachments?.values?.() ?? [])].map((x) => x.name ?? 'file').join(' / '), m.reference?.messageId ? '返信' : '', m.url].map(cell).join(',') + '\r\n'; job.rows++;
                u.count++; u.channels.add(ch.name);
                if (job.keptMsgs < MAX_MSGS) { const rec = { at: m.createdTimestamp, userId: a.id, userName: u.name, channel: ch.name, content: clip(m.content ?? '', 800), files: [...(m.attachments?.values?.() ?? [])].map((x) => x.name ?? 'file'), url: m.url }; if (u.msgs.length < PER_USER * 4) u.msgs.push(rec); job.timeline.push(rec); job.keptMsgs++; } else job.msgsCut = true; if (m.createdTimestamp < u.first) u.first = m.createdTimestamp; if (m.createdTimestamp > u.last) u.last = m.createdTimestamp;
              }
              if (out) { try { fs.appendFileSync(file, out); } catch { /* 書けなければ、画面の分だけ */ } }
              if (job.scanned > MAX_SCAN) job.truncated = job.truncated ?? 'scan';
              before = batch.last().id; if (old || batch.size < 100) break;
            }
          } catch { /* 読めないチャンネルは、とばす */ }
          job.done++;
        }
      }));
      if (!job.truncated && Date.now() > deadline && next < list.length) job.truncated = 'time';
      job.status = job.cancel ? 'stopped' : 'done';
    } catch (e) { console.warn('[auditlog] 発言した人の一覧に失敗:', e.message); job.status = 'error'; job.error = e.message; }
    finally {
      job.finishedAt = Date.now();
      job.timeline.sort((a, b) => b.at - a.at);
      for (const u of job.users.values()) u.msgs.sort((a, b) => b.at - a.at); // 新しい順
      const t = setTimeout(() => { if (jobs.get(g) === job) jobs.delete(g); rmFile(file); }, KEEP_MS); t.unref?.();
    }
  })();
  return job;
}
