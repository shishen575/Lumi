import express from 'express';
import session from 'express-session';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SqliteStore } from './session-store.js';
import { memoryInfo, releaseItem } from './memory.js';
import { latencyRows, latencySummary } from './latency.js';
import { guildAccess, mountAccessRoutes, resolveAccess, isOperator } from './access.js';
import { getKV, setKV, db } from './db.js';
import { mountMigration } from './migrate.js';
import { mountInternalApi } from './internal-api.js';

const API = 'https://discord.com/api/v10';
const PERM_ADMIN = 0x8n; // 管理者(BOTを招待できるかの判定に使う)

export function startWeb(client, features) {
  const app = express();
  const BASE = (process.env.BASE_URL || 'http://localhost:3000').trim().replace(/\/+$/, ''); // 末尾のスラッシュは取り除く(あると、ログイン用のアドレスが // になって、Discordのログインが失敗する)
  app.set('trust proxy', 1); // Cloudflare Tunnel / リバプロ越し
  mountInternalApi(app, client); // INTERNAL_API_SECRET があるときだけ(サイトとの連携。署名の確認のため、本文をそのまま受け取る)
  app.use(express.json());
  mountMigration(app); // MIGRATION_TOKEN があるときだけ(データの引っ越し用)
  app.use(session({
    secret: process.env.SESSION_SECRET, resave: false, saveUninitialized: false, store: new SqliteStore(),
    cookie: { httpOnly: true, sameSite: 'lax', secure: BASE.startsWith('https'), maxAge: 7 * 864e5 },
  }));

  // ---------- 公式サイト(site/ を / で配信)とダッシュボード(public/ を /dashboard/ で配信) ----------
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..');
  app.use('/dashboard', express.static(path.join(root, 'public')));
  app.use(express.static(path.join(root, 'site')));
  app.use('/about', (req, res) => res.redirect(301, req.path === '/' ? '/' : req.path)); // 旧URL
  const inviteUrl = () => `https://discord.com/oauth2/authorize?${new URLSearchParams({
    client_id: process.env.DISCORD_CLIENT_ID, scope: 'bot applications.commands', permissions: '8', integration_type: '0' })}`;
  app.get('/api/public', (req, res) => res.json({ invite: inviteUrl(), servers: client.guilds.cache.size })); // 未ログインでも取得可(招待リンクと稼働数のみ)

  // ---------- OAuth2 ----------
  app.get('/auth/login', (req, res) => {
    req.session.state = crypto.randomBytes(16).toString('hex');
    res.redirect(`https://discord.com/oauth2/authorize?${new URLSearchParams({
      client_id: process.env.DISCORD_CLIENT_ID, response_type: 'code', scope: 'identify guilds',
      redirect_uri: `${BASE}/auth/callback`, state: req.session.state })}`);
  });
  app.get('/auth/callback', async (req, res) => {
    try {
      if (!req.query.code || req.query.state !== req.session.state) return res.status(400).send('invalid state');
      const tok = await fetch(`${API}/oauth2/token`, {
        method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: process.env.DISCORD_CLIENT_ID, client_secret: process.env.DISCORD_CLIENT_SECRET,
          grant_type: 'authorization_code', code: req.query.code, redirect_uri: `${BASE}/auth/callback` }),
      }).then((r) => r.json());
      if (!tok.access_token) return res.status(400).send('token error');
      const h = { Authorization: `Bearer ${tok.access_token}` };
      const [user, guilds] = await Promise.all([
        fetch(`${API}/users/@me`, { headers: h }).then((r) => r.json()),
        fetch(`${API}/users/@me/guilds`, { headers: h }).then((r) => r.json()),
      ]);
      // サーバー一覧は保持するが、アクセストークンは保存しない。
      // 操作できるかどうかは、API側で毎回ライブに確認する(権限が変わったら即反映される)
      req.session.user = { id: user.id, name: user.global_name || user.username };
      req.session.guilds = guilds.map((g) => ({
        id: g.id, name: g.name, icon: g.icon,
        canInvite: g.owner || (BigInt(g.permissions) & PERM_ADMIN) !== 0n, // BOT未導入のサーバーに招待できる人
      }));
      res.redirect('/dashboard/');
    } catch (e) { console.error(e); res.status(500).send('login failed'); }
  });
  app.post('/auth/logout', (req, res) => req.session.destroy(() => res.json({ ok: true })));

  // ---------- API ----------
  const api = express.Router();
  api.use((req, res, next) => (req.session.user ? next() : res.status(401).json({ error: 'login required' })));

  // 通信の速さの記録(運営だけ)。ゲートウェイ・REST・処理の止まりの推移
  api.get('/ops/latency', (req, res) => {
    if (!isOperator(req.session.user.id)) return res.status(403).json({ error: '運営だけが見られます' });
    const hours = Math.min(336, Math.max(1, Number(req.query.hours) || 6));
    res.json({ hours, rows: latencyRows(hours), summary: latencySummary(hours) });
  });
  // メモリの内訳と、手放せるもの(辞書など)。運営だけ
  api.get('/ops/memory', (req, res) => {
    if (!isOperator(req.session.user.id)) return res.status(403).json({ error: '運営だけが見られます' });
    res.json(memoryInfo());
  });
  api.post('/ops/memory/release', (req, res) => {
    if (!isOperator(req.session.user.id)) return res.status(403).json({ error: '運営だけが手放せます' });
    if (!releaseItem(String(req.body?.name ?? ''))) return res.status(404).json({ error: 'そのものは、ありません' });
    console.log(`[memory] 運営(${req.session.user.id})が、${req.body.name} を手放しました`);
    setTimeout(() => res.json(memoryInfo()), 3500); // 片付けが終わってから、数字を返す
  });
  api.get('/me', (req, res) => res.json({ user: req.session.user }));
  api.get('/features', (req, res) => res.json(features.map((f) => ({ name: f.name, title: f.title, ui: f.ui }))));
  const invite = () => `https://discord.com/oauth2/authorize?${new URLSearchParams({
    client_id: process.env.DISCORD_CLIENT_ID, scope: 'bot applications.commands', permissions: '8', integration_type: '0' })}`; // 管理者権限
  api.get('/guilds', async (req, res) => {
    const uid = req.session.user.id, op = isOperator(uid), seen = new Set();
    const rows = await Promise.all(req.session.guilds.map(async (g) => {
      seen.add(g.id);
      const guild = client.guilds.cache.get(g.id);
      if (guild) { const { level } = await resolveAccess(guild, uid); return level ? { id: g.id, name: g.name, icon: g.icon, botIn: true, level } : null; }
      return g.canInvite ? { id: g.id, name: g.name, icon: g.icon, botIn: false } : null; // 未導入: 招待ボタン用
    }));
    const guilds = rows.filter(Boolean);
    if (op) for (const g of client.guilds.cache.values()) if (!seen.has(g.id)) guilds.push({ id: g.id, name: g.name, icon: g.icon, botIn: true, level: 'operator' });
    res.json({ guilds, invite: invite(), operator: op });
  });

  // /api/guilds/:gid/... は権限チェック済み。req.guild / req.access / req.actor / req.canAssign が使える
  const guildApi = express.Router({ mergeParams: true });
  guildApi.use(guildAccess(client));
  mountAccessRoutes(guildApi);
  guildApi.get('/roles', (req, res) => {
    const me = req.guild.members.me;
    res.json(req.guild.roles.cache
      .filter((r) => r.id !== req.guild.id && !r.managed)
      .sort((a, b) => b.position - a.position)
      .map((r) => ({ id: r.id, name: r.name, color: r.hexColor, assignable: r.position < me.roles.highest.position && req.canAssign(r) })));
  });
  // 文字のチャンネルと、スレッド(いま開いているもの)。スレッドは「親チャンネル › スレッド名」で出す
  guildApi.get('/channels', (req, res) => res.json(
    req.guild.channels.cache.filter((c) => c.isTextBased() && !c.isVoiceBased())
      .map((c) => ({ id: c.id, name: c.isThread() ? `${c.parent?.name ?? '?'} › ${c.name}` : c.name, type: c.type, thread: c.isThread() })).sort((a, b) => a.name.localeCompare(b.name))));

  // 各機能は /api/guilds/:gid/f/<name>/ に自分のRouterを持つ
  for (const f of features) {
    const router = express.Router({ mergeParams: true });
    f.register({ client, router, db, getKV, setKV });
    guildApi.use(`/f/${f.name}`, router);
    console.log(`[feature] ${f.name} loaded`);
  }
  api.use('/guilds/:gid', guildApi);
  app.use('/api', api);

  const port = Number(process.env.PORT || process.env.SERVER_PORT) || 3000;
  app.listen(port, () => console.log(`Dashboard: ${BASE} (port ${port})`));
}
