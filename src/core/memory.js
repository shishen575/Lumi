// メモリの内訳と、手放せるもの(辞書など)の一覧。運営が、ダッシュボードから、手放せるようにする
const items = new Map(); // name -> { label, loaded(), release() }
/** 手放せるものを、登録する(読み込んでいるか・手放す、を、渡す) */
export function registerReleasable(name, item) { items.set(name, item); }
export function memoryInfo() {
  const m = process.memoryUsage(), mb = (n) => Math.round(n / 1048576);
  return { rss: mb(m.rss), heap: mb(m.heapUsed), external: mb(m.external), buffers: mb(m.arrayBuffers), uptimeMin: Math.round(process.uptime() / 60),
    items: [...items].map(([name, it]) => ({ name, label: it.label, loaded: !!it.loaded() })) };
}
/** 手放す(すぐ、GCも動かす)。手放せたら true */
export function releaseItem(name) { const it = items.get(name); if (!it) return false; it.release(); return true; }
