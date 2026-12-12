import { canEditAccess } from '../../core/access.js';
import { getSettings, saveSettings } from './settings.js';
import { stockHoldersAll, adjustItem, allItems, richest, allHoldings, jailed, release, jailLeft, releaseAll, peek, recentFines, claimFineRefund, audit, recentAudit, adjustBalance, clearCooldowns } from './db.js';
import { treasury, setTreasury, addTreasury, circulation, pay } from './ledger.js';
import { JOBS, CRIMES } from './jobs.js';
import { HEISTS } from './heist.js';
import { DEFAULT_RANKS, MAX_RANKS } from './ranks.js';
import { POLICE_BONUS_CAP } from './wanted.js';
import { SCHEMA, jobOf, wantedCfg, marketCfg } from './balance.js';
import { FX_LABELS, SLOTS, MAX_SHOP_ITEMS, DEFAULT_SHOP, SHOP_MAX_STACK, shopById, shopItems } from './shop.js';
import { COMPANIES, MAX_CUSTOM_STOCKS, companiesOf, sanitizeCustomStocks, VOL_LABELS, VOL_LEVELS, DEFAULT_NAMES, DEFAULT_LEVELS, companyOf, DEFAULT_EVENTS, MAX_EVENTS } from './stocks.js';
import { assetRanking } from './assets.js';
import { PANELS, panelState, installPanel, removePanel, retiredOf, refreshPanel } from './panels.js';
import { customPanels, saveCustomPanel, removeCustomPanel, removeCustomButton, retiredOfCustom, MAX_CUSTOM, MAX_BUTTONS } from './custompanels.js';
import { commandCatalog } from '../../core/commands.js';
import { marketNow, unitPrice } from './stockmarket.js';
import { catPanels, catRetired, installCatPanel, removeCatPanel, buttonsOf, HUB_EXCLUDE, BUILTIN_CATEGORIES } from './hub.js';
import { commandCategories } from '../../core/commands.js';
import { MAX_PETS, DEFAULT_PETS, PET_FX_KEYS, speciesOf } from './pets.js';
import { itemById as marketItemById, ITEMS as MARKET_ITEMS } from './market.js';
import { INDEX_TARGETS } from './priceindex.js';
import { MAX_LOTTERIES, DEFAULT_LOTTERY } from './lottery.js';
import { MAX_PROPERTIES, DEFAULT_ESTATE, estateById } from './estate.js';
import { SLOT_SYMBOLS, CHERRY_TWO, CHERRY_ONE, slotRtp, slotScale, chinchiroScale, bjScale, bjStats } from './games.js';

/** router は /api/guilds/:gid/f/economy に載っていて、req.guild / req.access が使える */
export function mountApi(router, client = null) {
  const view = (req) => ({ ...getSettings(req.guild.id), treasury: treasury(req.guild.id), circulation: circulation(req.guild.id), canEditBudget: canEditAccess(req.access) });

  // 職業の昇進・指名手配の設定画面に必要な情報(数字は、このサーバーの設定を反映)
  router.get('/jobs-meta', (req, res) => {
    const s = getSettings(req.guild.id), wc = wantedCfg(s);
    res.json({
      jobs: Object.entries(JOBS).map(([key, j]) => ({ key, name: j.name, emoji: j.emoji })), defaults: DEFAULT_RANKS, maxRanks: MAX_RANKS,
      heat: [...Object.entries(CRIMES).map(([k, c]) => ({ name: `${c.emoji} ${c.name}`, heat: wc.heatCrime(k) })), ...Object.values(HEISTS).map((T) => ({ name: `${T.emoji} ${T.name}`, heat: wc.heatHeist(T.id) }))],
      heatPerStar: wc.heatPerStar, penaltyPerStar: Math.round(wc.penalty * 100), arrestChance: Math.round(wc.arrestChance * 100), arrestCdMin: wc.arrestCd / 60000, arrestCdWinMin: wc.arrestCdWin / 60000,
      bonusBase: Math.round(jobOf(s, 'police').bonus.chance * 100), bonusCap: Math.round(POLICE_BONUS_CAP * 100),
    });
  });
  // お店・ペット・株・宝くじ・不動産の設定画面に必要な、固定の情報
  router.get('/extras-meta', (req, res) => res.json({
    fx: FX_LABELS, slots: SLOTS, maxShop: MAX_SHOP_ITEMS, defaultShop: DEFAULT_SHOP, maxEvents: MAX_EVENTS, defaultEvents: DEFAULT_EVENTS, maxPets: MAX_PETS, defaultPets: DEFAULT_PETS, petFx: PET_FX_KEYS,
    maxCustomStocks: MAX_CUSTOM_STOCKS, companies: COMPANIES.map((c) => ({ id: c.id, base: c.base, blurb: c.blurb, crypto: !!c.crypto })), volLabels: VOL_LABELS, volLevels: VOL_LEVELS, defaultNames: DEFAULT_NAMES, defaultLevels: DEFAULT_LEVELS,
    indexTargets: INDEX_TARGETS, maxLotteries: MAX_LOTTERIES, defaultLottery: DEFAULT_LOTTERY, maxProperties: MAX_PROPERTIES, defaultEstate: DEFAULT_ESTATE,
  }));
  // ゲームバランス: 変えられる数字の一覧(初期値・いまの値)と、保存
  router.get('/balance', (req, res) => {
    const s = getSettings(req.guild.id);
    res.json({ currencyEmoji: s.currencyEmoji, params: SCHEMA.map((x) => ({ ...x, value: s.balance?.[x.key] ?? null })) });
  });
  router.put('/balance', (req, res) => {
    const s = saveSettings(req.guild.id, { balance: req.body?.values ?? {} }); // { キー: 数値 | null(初期値に戻す) }
    res.json({ overrides: s.balance, count: Object.keys(s.balance).length });
  });
  router.get('/settings', (req, res) => res.json(view(req)));
  router.put('/settings', (req, res) => {
    const b = req.body ?? {};
    // 予算のオン・オフは、お金の総量を決めるので、オーナー・管理者・運営だけ
    if (b.budgetEnabled !== undefined && !!b.budgetEnabled !== getSettings(req.guild.id).budgetEnabled && !canEditAccess(req.access)) {
      return res.status(403).json({ error: '予算のオン・オフを変えられるのは、サーバーのオーナー・管理者・運営だけです' });
    }
    if (b.customStocks !== undefined) { // 作った会社を消すときは、その会社の株を持っている人が、いないこと(株が、行き場を失わないように)
      const g = req.guild.id, cur = getSettings(g).customStocks ?? [], next = sanitizeCustomStocks(b.customStocks, cur), gone = cur.filter((c) => !next.some((n) => n.id === c.id));
      const held = stockHoldersAll(g).filter((r) => gone.some((c) => c.id === r.company));
      if (held.length) return res.status(400).json({ error: `「${gone.filter((c) => held.some((r) => r.company === c.id)).map((c) => c.name).join('・')}」の株を持っている人がいるので、消せません。全員が売ったあとで、消してください。` });
    }
    const before = getSettings(req.guild.id);
    saveSettings(req.guild.id, b);
    const after = getSettings(req.guild.id);
    if (client && (before.workSplit !== after.workSplit || before.workChannelPlain !== after.workChannelPlain || before.workChannelGimmick !== after.workChannelGimmick)) for (const k of ['work', 'workg']) refreshPanel(client, req.guild.id, k).catch(() => {}); // バイトの分け方を変えたら、置いてあるパネルも、書き直す
    res.json(view(req));
  });

  // 予算の金額: set(その金額にする) / add(追加) / subtract(減らす)
  router.post('/budget', (req, res) => {
    if (!canEditAccess(req.access)) return res.status(403).json({ error: '予算を変えられるのは、サーバーのオーナー・管理者・運営だけです' });
    const amount = Math.floor(Number(req.body?.amount));
    if (!Number.isFinite(amount) || amount < 0 || amount > 1e12) return res.status(400).json({ error: '金額は、0以上の整数にしてください' });
    const mode = req.body?.mode;
    if (mode === 'set') setTreasury(req.guild.id, amount);
    else if (mode === 'add') addTreasury(req.guild.id, amount);
    else if (mode === 'subtract') addTreasury(req.guild.id, -amount);
    else return res.status(400).json({ error: '操作が不正です' });
    res.json(view(req));
  });

  // みんなの持ち物: だれが、どの品(お店・闇市)・ペット・物件・株を持っているか
  router.get('/holdings', async (req, res) => {
    const s = getSettings(req.guild.id), h = allHoldings(req.guild.id), users = new Map();
    const row = (id) => { if (!users.has(id)) users.set(id, { user_id: id, money: 0, items: [], effects: [], pets: [], estate: [], stocks: [] }); return users.get(id); };
    const itemName = (id) => { const sh = shopById(s, id); if (sh) return { name: sh.name, emoji: sh.emoji, kind: 'shop' }; const m = marketItemById(id); return m ? { name: m.name, emoji: m.emoji, kind: 'market' } : { name: '(削除された品)', emoji: '❔', kind: 'gone' }; };
    for (const a of h.accounts) row(a.user_id).money = a.wallet + a.bank;
    for (const x of h.items) row(x.user_id).items.push({ ...itemName(x.item), qty: x.qty });
    for (const x of h.status) { const sh = shopById(s, x.item); row(x.user_id).effects.push({ name: sh?.name ?? '(削除された品)', emoji: sh?.emoji ?? '❔', left: x.until - Date.now() }); }
    for (const x of h.pets) { const sp = speciesOf(s, x.species); row(x.user_id).pets.push({ name: x.name, species: sp.name, emoji: sp.emoji, xp: x.xp }); }
    for (const x of h.estate) { const p = estateById(s, x.property); row(x.user_id).estate.push({ name: p?.name ?? '(削除された物件)', emoji: p?.emoji ?? '🏠', count: x.count }); }
    for (const x of h.stocks) { const c = companiesOf(s).find((k) => k.id === x.company); if (c) { const n = companyOf(s, c); row(x.user_id).stocks.push({ name: n.ticker, emoji: n.emoji, shares: x.shares }); } }
    const list = [...users.values()].filter((u) => u.items.length || u.effects.length || u.pets.length || u.estate.length || u.stocks.length).sort((a, b) => b.money - a.money).slice(0, 300);
    const out = await Promise.all(list.map(async (u) => { const m = req.guild.members.cache.get(u.user_id) ?? (await req.guild.members.fetch(u.user_id).catch(() => null)); return { ...u, name: m?.displayName ?? u.user_id }; }));
    res.json({ currencyEmoji: s.currencyEmoji, users: out });
  });

  router.get('/assets', async (req, res) => { // 総資産ランキング(現金 + 株 + ペット + 不動産)
    const rows = assetRanking(getSettings(req.guild.id), req.guild.id).slice(0, 10);
    res.json(await Promise.all(rows.map(async (r) => ({ ...r, name: (req.guild.members.cache.get(r.user_id) ?? (await req.guild.members.fetch(r.user_id).catch(() => null)))?.displayName ?? r.user_id }))));
  });
  router.get('/richest', async (req, res) => {
    const rows = richest(req.guild.id, 10);
    res.json(await Promise.all(rows.map(async (r) => {
      const m = req.guild.members.cache.get(r.user_id) ?? (await req.guild.members.fetch(r.user_id).catch(() => null));
      return { user_id: r.user_id, name: m?.displayName ?? r.user_id, total: r.total, wallet: r.wallet, bank: r.bank };
    })));
  });

  // 留置場: いま入っている人の一覧と、釈放(サーバー側で、管理者が行う)
  router.get('/jail', async (req, res) => {
    const now = Date.now();
    res.json(await Promise.all(jailed(req.guild.id, now).map(async (r) => {
      const m = req.guild.members.cache.get(r.user_id) ?? (await req.guild.members.fetch(r.user_id).catch(() => null));
      return { user_id: r.user_id, name: m?.displayName ?? r.user_id, left: r.jail_until - now };
    })));
  });
  router.post('/release', (req, res) => {
    const g = req.guild.id;
    if (req.body?.all) { const n = releaseAll(g); audit(g, req.actor, null, '全員を釈放', null, `${n}人`); return res.json({ released: n }); }
    const uid = String(req.body?.user_id ?? '');
    if (!/^\d{5,25}$/.test(uid)) return res.status(400).json({ error: 'ユーザーが不正です' });
    if (!jailLeft(g, uid)) return res.status(404).json({ error: 'その人は、留置場にいません' });
    release(g, uid); audit(g, req.actor, uid, '釈放', null, null); res.json({ released: 1 });
  });

  /* ---------- 管理者の操作(残高の調整・罰金の返金)。お金を動かすので、オーナー・管理者・運営だけ。すべて記録に残す ---------- */
  const adminOnly = (req, res) => { if (canEditAccess(req.access)) return true; res.status(403).json({ error: 'この操作ができるのは、サーバーのオーナー・管理者・運営だけです' }); return false; };
  const ID = /^\d{5,25}$/;
  const nameOf = async (guild, id) => (guild.members.cache.get(id) ?? (await guild.members.fetch(id).catch(() => null)))?.displayName ?? id;

  // メンバーを名前で探す(最大10人)
  router.get('/members', async (req, res) => {
    const q = String(req.query.q ?? '').trim().slice(0, 32);
    if (!q) return res.json([]);
    const found = ID.test(q) ? [await req.guild.members.fetch(q).catch(() => null)].filter(Boolean) : [...(await req.guild.members.search({ query: q, limit: 10 }).catch(() => new Map())).values()];
    res.json(found.filter((m) => !m.user.bot).map((m) => ({ id: m.id, name: m.displayName })));
  });
  // 1人の口座と、最近の罰金
  // パネル(ボタンつきのメッセージ)の設置・撤去。設置したサーバーでは、元のコマンドを廃止できる
  const panelView = (g, kind) => { const st = panelState(g)[kind]; return { kind, title: PANELS[kind].title, commands: PANELS[kind].commands, installed: st ? { channel_id: st.ch, retire: retiredOf(kind, st), hide: retiredOf(kind, st).length > 0, sticky: st.sticky !== false, link: `https://discord.com/channels/${g}/${st.ch}/${st.msg}` } : null }; };
  router.get('/panels', (req, res) => res.json(Object.keys(PANELS).map((k) => panelView(req.guild.id, k))));
  router.post('/panels/:kind', async (req, res) => {
    if (!adminOnly(req, res)) return;
    const kind = req.params.kind; if (!PANELS[kind]) return res.status(404).json({ error: 'パネルの種類が不正です' });
    const chId = String(req.body?.channel_id ?? ''); if (!ID.test(chId)) return res.status(400).json({ error: 'チャンネルを選んでください' });
    try { await installPanel(client, req.guild.id, kind, chId, Array.isArray(req.body?.retire) ? req.body.retire : req.body?.hide !== false, req.body?.sticky !== false); }
    catch (e) { return res.status(400).json({ error: e.code === 50013 || e.code === 50001 ? 'そのチャンネルに、メッセージを送る権限がありません' : e.message }); }
    audit(req.guild.id, req.actor, null, `${PANELS[kind].title}を設置`, null, (Array.isArray(req.body?.retire) ? (req.body.retire.length ? `廃止: ${req.body.retire.map((n) => '/' + n).join(' ')}` : 'コマンドは残す') : req.body?.hide !== false ? 'コマンドを廃止' : 'コマンドは残す'));
    res.json(panelView(req.guild.id, kind));
  });
  router.delete('/panels/:kind', async (req, res) => {
    if (!adminOnly(req, res)) return;
    const kind = req.params.kind; if (!PANELS[kind]) return res.status(404).json({ error: 'パネルの種類が不正です' });
    await removePanel(client, req.guild.id, kind);
    audit(req.guild.id, req.actor, null, `${PANELS[kind].title}を撤去`, null, 'コマンドを元に戻した');
    res.json(panelView(req.guild.id, kind));
  });
  // カスタムパネル: どんなコマンドでも、ボタンにして置ける
  const SUP = new Set([3, 4, 5, 10]);
  // どのパネルが、どのコマンドを廃止しているか(カスタムパネルで、廃止ずみのコマンドを、選択肢から外すのに使う)
  const retiredBy = (g) => {
    const m = {}, add = (n, by) => (m[n] ??= []).push(by);
    for (const [kind, st] of Object.entries(panelState(g))) if (PANELS[kind]) for (const n of retiredOf(kind, st)) add(n, `panel:${kind}`);
    for (const [id, p] of Object.entries(customPanels(g))) for (const n of retiredOfCustom(p)) add(n, `custom:${id}`);
    return m;
  };
  router.get('/command-catalog', (req, res) => res.json({ retiredBy: retiredBy(req.guild.id), max: MAX_CUSTOM, maxButtons: MAX_BUTTONS, commands: commandCatalog().filter((c) => c.name !== 'dashboard').map((c) => ({ name: c.name, description: c.description,
    subs: (c.options ?? []).filter((o) => o.type === 1).map((sc) => ({ name: sc.name, description: sc.description, options: (sc.options ?? []).map(optInfo) })),
    unsupported: (c.options ?? []).some((o) => o.type === 2), options: (c.options ?? []).filter((o) => o.type !== 1).map(optInfo) })) }));
  const optInfo = (o) => ({ name: o.name, description: o.description, type: o.type, required: !!o.required, supported: SUP.has(o.type), choices: o.choices ?? null, min: o.min_value ?? null, max: o.max_value ?? null });
  const customView = (g) => Object.entries(customPanels(g)).map(([id, p]) => ({ id, ...p, retire: retiredOfCustom(p), link: `https://discord.com/channels/${g}/${p.ch}/${p.msg}` }));
  router.get('/custom-panels', (req, res) => res.json(customView(req.guild.id)));
  router.put('/custom-panels/:id', async (req, res) => {
    if (!adminOnly(req, res)) return;
    const id = req.params.id === 'new' ? null : req.params.id; if (id && !customPanels(req.guild.id)[id]) return res.status(404).json({ error: 'パネルが、ありません' });
    try { const p = await saveCustomPanel(client, req.guild.id, id, req.body ?? {}, String(req.body?.channel_id ?? '')); audit(req.guild.id, req.actor, null, `カスタムパネルを${id ? '更新' : '設置'}(${p.title})`, null, `ボタン ${p.buttons.length}個${p.retire?.length ? ` / 廃止: ${p.retire.map((n) => '/' + n).join(' ')}` : ''}`); res.json(customView(req.guild.id).find((x) => x.id === p.id)); }
    catch (e) { res.status(400).json({ error: e.code === 50013 || e.code === 50001 ? 'そのチャンネルに、メッセージを送る権限がありません' : e.message }); }
  });
  router.delete('/custom-panels/:id/buttons/:idx', async (req, res) => {
    if (!adminOnly(req, res)) return;
    try { const p = await removeCustomButton(client, req.guild.id, req.params.id, Number(req.params.idx)); audit(req.guild.id, req.actor, null, `カスタムパネルのボタンを削除(${p.title})`, null, p.retire.length ? `廃止中: ${p.retire.map((n) => '/' + n).join(' ')}` : ''); res.json(customView(req.guild.id).find((x) => x.id === p.id)); }
    catch (e) { res.status(400).json({ error: e.message }); }
  });
  router.delete('/custom-panels/:id', async (req, res) => {
    if (!adminOnly(req, res)) return;
    const ok = await removeCustomPanel(client, req.guild.id, req.params.id); if (!ok) return res.status(404).json({ error: 'パネルが、ありません' });
    audit(req.guild.id, req.actor, null, 'カスタムパネルを撤去', null, ''); res.json({ ok: true });
  });
  // カテゴリーパネル(コマンドを、カテゴリーごとに、独立したパネルにする。専用のパネルがあるカテゴリーは、除く)
  const catView = (g) => { const all = catPanels(g); return commandCategories().filter((c) => !BUILTIN_CATEGORIES.has(c.id) && buttonsOf(c).length).map((c) => { const st = all[c.id]; return { id: c.id, title: c.title, emoji: c.emoji ?? '📁', commands: c.commands.filter((n) => !HUB_EXCLUDE.has(n)), buttons: buttonsOf(c).length,
    installed: st?.msg ? { channel_id: st.ch, retire: catRetired(c.id, st), sticky: st.sticky !== false, link: `https://discord.com/channels/${g}/${st.ch}/${st.msg}` } : null }; }); };
  router.get('/cat-panels', (req, res) => res.json(catView(req.guild.id)));
  router.post('/cat-panels/:id', async (req, res) => {
    if (!adminOnly(req, res)) return;
    if (BUILTIN_CATEGORIES.has(req.params.id)) return res.status(400).json({ error: 'このカテゴリーは、専用のパネル(上の「犯罪パネル」など)を使ってください' });
    try { await installCatPanel(client, req.guild.id, req.params.id, String(req.body?.channel_id ?? ''), Array.isArray(req.body?.retire) ? req.body.retire : [], req.body?.sticky !== false); }
    catch (e) { return res.status(400).json({ error: e.code === 50013 || e.code === 50001 ? 'そのチャンネルに、メッセージを送る権限がありません' : e.message }); }
    const v = catView(req.guild.id).find((x) => x.id === req.params.id); audit(req.guild.id, req.actor, null, `カテゴリーパネルを設置(${v?.title})`, null, v?.installed?.retire.length ? `廃止: ${v.installed.retire.map((n) => '/' + n).join(' ')}` : 'コマンドは残す'); res.json(v);
  });
  router.delete('/cat-panels/:id', async (req, res) => { if (!adminOnly(req, res)) return; await removeCatPanel(client, req.guild.id, req.params.id); audit(req.guild.id, req.actor, null, `カテゴリーパネルを撤去(${req.params.id})`, null, 'コマンドを元に戻した'); res.json(catView(req.guild.id).find((x) => x.id === req.params.id) ?? null); });
  // みんなの持ち株: 会社ごとの株主と、株の割合(その人の持ち株 ÷ みんなの持ち株の合計)
  router.get('/stock-holders', async (req, res) => {
    const g = req.guild.id, s = getSettings(g), market = marketNow(s, g), all = stockHoldersAll(g);
    const out = await Promise.all(market.map(async (m) => {
      const c = companyOf(s, m.company), px = unitPrice(m.price), rows = all.filter((r) => r.company === c.id).sort((a, b) => b.shares - a.shares), total = rows.reduce((a, r) => a + r.shares, 0);
      const holders = await Promise.all(rows.slice(0, 20).map(async (r) => ({ user_id: r.user_id, name: await nameOf(req.guild, r.user_id), shares: r.shares, pct: total ? Math.round((r.shares / total) * 1000) / 10 : 0, value: r.shares * px })));
      return { id: c.id, emoji: c.emoji, ticker: c.ticker, name: c.name, price: px, total, count: rows.length, value: total * px, holders };
    }));
    res.json({ currencyEmoji: s.currencyEmoji, companies: out });
  });
  // 品の付与・回収: 付けられる品の一覧(お店 + 闇市)と、その人がいま持っている個数
  const grantables = (s) => [...shopItems(s).map((x) => ({ id: x.id, name: x.name, emoji: x.emoji, kind: 'shop', max: SHOP_MAX_STACK })), ...MARKET_ITEMS.map((x) => ({ id: x.id, name: x.name, emoji: x.emoji, kind: 'market', max: marketCfg(s).maxStack }))];
  const heldItems = (s, g, uid) => { const own = allItems(g, uid); return grantables(s).map((x) => ({ ...x, qty: own[x.id] ?? 0 })); };
  router.post('/grant-item', async (req, res) => {
    if (!adminOnly(req, res)) return;
    const b = req.body ?? {}, g = req.guild.id, uid = String(b.user_id ?? ''), n = Math.floor(Number(b.amount));
    if (!ID.test(uid)) return res.status(400).json({ error: 'ユーザーが不正です' });
    if (!['add', 'remove'].includes(b.mode)) return res.status(400).json({ error: '操作が不正です' });
    if (!Number.isFinite(n) || n < 1 || n > 99) return res.status(400).json({ error: '個数は、1〜99にしてください' });
    const s = getSettings(g);
    if (b.item === 'all') { // 全部の品を、1つずつ(または、指定の個数ずつ)付ける・取り上げる
      let kinds = 0, units = 0;
      for (const x of grantables(s)) { const r = adjustItem(g, uid, x.id, b.mode === 'add' ? n : -n, x.max); if (r.before !== r.after) { kinds++; units += Math.abs(r.after - r.before); } }
      if (!kinds) return res.status(400).json({ error: b.mode === 'add' ? 'どの品も、これ以上は持てません' : '品を持っていません' });
      audit(g, req.actor, uid, `全部の品を${b.mode === 'add' ? '付与' : '回収'}`, units, `${n}個ずつ / ${kinds}種類${b.note ? ` / ${b.note}` : ''}`);
      return res.json({ items: heldItems(s, g, uid), kinds, units });
    }
    const it = grantables(s).find((x) => x.id === b.item);
    if (!it) return res.status(400).json({ error: 'その品は、ありません' });
    const { before, after } = adjustItem(g, uid, it.id, b.mode === 'add' ? n : -n, it.max);
    if (before === after) return res.status(400).json({ error: b.mode === 'add' ? `これ以上は持てません(最大${it.max}個)` : '持っていません' });
    audit(g, req.actor, uid, `${it.name}を${b.mode === 'add' ? '付与' : '回収'}`, after - before, `${before} → ${after}個${b.note ? ` / ${b.note}` : ''}`);
    res.json({ items: heldItems(s, g, uid), before, after });
  });
  router.get('/account/:uid', async (req, res) => {
    const g = req.guild.id, uid = req.params.uid;
    if (!ID.test(uid)) return res.status(400).json({ error: 'ユーザーが不正です' });
    const a = peek(g, uid);
    res.json({ id: uid, name: await nameOf(req.guild, uid), wallet: a.wallet, bank: a.bank, jailLeft: jailLeft(g, uid), fines: recentFines(g, uid, 10), items: heldItems(getSettings(g), g, uid) });
  });
  // 残高の調整
  router.post('/adjust', async (req, res) => {
    if (!adminOnly(req, res)) return;
    const b = req.body ?? {}, g = req.guild.id, uid = String(b.user_id ?? '');
    const amount = Math.floor(Number(b.amount));
    if (!ID.test(uid)) return res.status(400).json({ error: 'ユーザーが不正です' });
    if (!['wallet', 'bank'].includes(b.target) || !['add', 'subtract', 'set'].includes(b.mode)) return res.status(400).json({ error: '操作が不正です' });
    if (!Number.isFinite(amount) || amount < 0 || amount > 1_000_000_000) return res.status(400).json({ error: '金額は、0以上の整数にしてください' });
    const s = getSettings(g);
    const before = peek(g, uid);
    const after = adjustBalance(g, uid, { target: b.target, mode: b.mode, amount, allowDebt: s.allowDebt });
    const col = b.target === 'bank' ? 'bank' : 'wallet';
    audit(g, req.actor, uid, `${b.target === 'bank' ? '銀行' : '手持ち'}を${{ add: '増やす', subtract: '減らす', set: '指定額にする' }[b.mode]}`, amount, `${before[col]} → ${after[col]}${b.note ? ` / ${b.note}` : ''}`);
    res.json({ wallet: after.wallet, bank: after.bank });
  });
  // クールダウンの解除
  router.post('/cooldown-reset', async (req, res) => {
    if (!adminOnly(req, res)) return;
    const uid = String(req.body?.user_id ?? ''), kind = req.body?.kind ?? 'all';
    if (!ID.test(uid) || !['all', 'crime', 'work', 'beg', 'heist'].includes(kind)) return res.status(400).json({ error: '指定が不正です' });
    const n = clearCooldowns(req.guild.id, uid, kind);
    audit(req.guild.id, req.actor, uid, `クールダウン解除(${kind})`, null, `${n}件`);
    res.json({ cleared: n });
  });
  // 罰金の返金(1つの罰金につき、1回だけ)
  router.post('/refund', async (req, res) => {
    if (!adminOnly(req, res)) return;
    const g = req.guild.id, id = Number(req.body?.fine_id);
    if (!Number.isInteger(id)) return res.status(400).json({ error: '罰金が不正です' });
    const row = claimFineRefund(g, id);
    if (!row) return res.status(404).json({ error: 'その罰金は、すでに返金済みか、返金できません' });
    const s = getSettings(g); const p = pay(g, row.user_id, row.amount, s); // 予算がオンのときは、予算から返す(足りなければ、ある分だけ)
    audit(g, req.actor, row.user_id, `罰金の返金(${row.kind === 'heist' ? '大型犯罪' : '犯罪'})`, p.paid, p.short ? `予算が足りず ${p.short} は返金できませんでした` : null);
    res.json({ paid: p.paid, short: p.short });
  });
  router.get('/audit', async (req, res) => {
    const rows = recentAudit(req.guild.id, 20);
    res.json(await Promise.all(rows.map(async (r) => ({ ...r, target_name: r.target_id ? await nameOf(req.guild, r.target_id) : null }))));
  });

  // 還元率(%)を変えたときの、配当表のプレビュー
  router.get('/rates', (req, res) => {
    const rate = Math.min(150, Math.max(50, Number.parseInt(req.query.rate, 10) || 95));
    const k = slotScale(rate);
    res.json({
      rate, baseSlotRtp: slotRtp() * 100,
      slot: SLOT_SYMBOLS.map((x) => ({ symbol: x.s, three: +(x.three * k).toFixed(2) })), cherryTwo: +(CHERRY_TWO * k).toFixed(2), cherryOne: +(CHERRY_ONE * k).toFixed(2),
      chinchiro: +chinchiroScale(rate).toFixed(3), blackjack: +bjScale(rate).toFixed(3), baseBlackjack: (1 + bjStats().win - bjStats().lose) * 100,
    });
  });
}
