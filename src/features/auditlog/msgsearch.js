import { collectTargets } from '../activity-roles/backfill.js';

/**
 * 特定のユーザーの発言を、期間を決めて、Discordの履歴から集める(保存はしない。メモリに、終わってから15分だけ残す)。
 * 全チャンネルと、スレッドの履歴を、新しい方から読んで、期間より古くなったら、そのチャンネルは終わりにする。
 */
const MAX_SCAN = 600_000;        // 読むメッセージの数の上限(多すぎるときは、途中で止める)
const MAX_RESULTS = 3000;        // 集める発言の数の上限
const MAX_MS = 15 * 60_000;      // 1回の検索にかける時間の上限
const KEEP_MS = 15 * 60_000;     // 結果を残す時間(終わってから)
const CONCURRENCY = 3;
const jobs = new Map();          // サーバーごとに、1つ

const snowflake = (ms) => String((BigInt(ms) - 1420070400000n) << 22n); // 時刻から、メッセージIDの目安を作る(これより前、を指定するため)
const clip = (s, n) => (s.length > n ? `${s.slice(0, n)}…` : s);

export const searchJob = (g) => { const j = jobs.get(g); if (j?.finishedAt && Date.now() - j.finishedAt > KEEP_MS) { jobs.delete(g); return null; } return j ?? null; };
export const isSearching = (g) => jobs.get(g)?.status === 'running';
export function cancelSearch(g) { const j = jobs.get(g); if (j?.status === 'running') { j.cancel = true; return true; } return false; }

/** 検索を始める(裏で動く)。from/to は、ミリ秒の時刻(to は、含まない)。始められたら job を返す */
export function startSearch(guild, { userId, userLabel = '', from, to, by = null, targets = collectTargets }) {
  const g = guild.id; if (isSearching(g)) return null;
  const job = { userId, userLabel, from, to, by, status: 'running', total: 0, done: 0, scanned: 0, results: [], found: 0, truncated: null, startedAt: Date.now(), finishedAt: null, error: null, cancel: false };
  jobs.set(g, job);
  (async () => {
    try {
      const list = await targets(guild);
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
              job.scanned += batch.size;
              let old = false;
              for (const m of batch.values()) {
                if (m.createdTimestamp < from) { old = true; continue; }
                if (m.author?.id !== userId) continue;
                job.found++;
                if (job.results.length < MAX_RESULTS) job.results.push({ id: m.id, at: m.createdTimestamp, channelId: ch.id, channel: ch.name, content: clip(m.content ?? '', 1500), files: [...(m.attachments?.values?.() ?? [])].map((a) => a.name ?? 'file'), url: m.url, reply: !!m.reference?.messageId });
                else job.truncated = job.truncated ?? 'results';
              }
              if (job.scanned > MAX_SCAN) job.truncated = job.truncated ?? 'scan';
              before = batch.last().id; if (old || batch.size < 100) break;
            }
          } catch { /* 読めないチャンネルは、とばす */ }
          job.done++;
        }
      }));
      if (!job.truncated && Date.now() > deadline && next < list.length) job.truncated = 'time';
      job.status = job.cancel ? 'stopped' : 'done';
    } catch (e) { console.warn('[auditlog] 発言の検索に失敗:', e.message); job.status = 'error'; job.error = e.message; }
    finally {
      job.finishedAt = Date.now(); job.results.sort((a, b) => b.at - a.at);
      const t = setTimeout(() => { if (jobs.get(g) === job) jobs.delete(g); }, KEEP_MS); t.unref?.(); // 誰も見ていなくても、15分たったら、メモリから消す
    }
  })();
  return job;
}
