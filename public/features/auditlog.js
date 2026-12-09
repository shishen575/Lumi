// 監査ログ(ロール・メンバー・チャンネル・メッセージ削除)
Dash.registerTab({
  name: 'auditlog', title: '監査ログ',
  pages: [{
    id: 'list', title: '監査ログ', icon: 'list',
    async render(el, { api, esc, pageHeader, gid }) {
      const [info, acts, chs] = await Promise.all([api('/info'), api('/actions'), api('/exclude')]);
      const F = { cat: '', action: '', channel: '', user: '', from: '', to: '' }; let rows = [], more = false, poll;
      const when = (t) => new Date(t).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
      const actionOpts = () => { const c = el.querySelector('#f-cat')?.value ?? ''; return acts.groups.filter((g) => !c || g.cat === c).flatMap((g) => g.actions); };
      // 画面の骨組みは、1回だけ作る(入力の途中で、描き直さない)。表だけを、書き換える
      el.innerHTML = `<style>.al-t th,.al-t td{text-align:left;vertical-align:top;padding:8px 10px}.al-t th{white-space:nowrap}.al-t td:nth-child(1),.al-t td:nth-child(2){white-space:nowrap}.al-t th:nth-child(3),.al-t th:nth-child(4){min-width:110px}.al-t td:nth-child(3),.al-t td:nth-child(4){max-width:190px;overflow-wrap:anywhere}.al-t td:nth-child(5){overflow-wrap:anywhere;min-width:220px}</style>${pageHeader('監査ログ', `ロール・メンバー・チャンネル・メッセージ削除を、記録しています(${info.days}日ぶん)。`)}
        ${info.canView ? '' : '<div class="card"><p class="hint" style="color:var(--bad,#c0392b)">BOTに「監査ログを表示」の権限がないので、記録されません。</p></div>'}
        <div class="card"><div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px;align-items:end">
          <div class="field" style="margin:0"><label class="f" for="f-cat">種類</label><select id="f-cat"><option value="">すべて</option>${Object.entries(info.cats).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}</select></div>
          <div class="field" style="margin:0"><label class="f" for="f-action">操作</label><select id="f-action"></select></div>
          <div class="field" style="margin:0"><label class="f" for="f-channel">チャンネル</label><select id="f-channel"><option value="">すべて</option>${chs.groups.map((g) => `<optgroup label="${esc(g.name)}">${g.channels.map((c) => `<option value="${c.id}">#${esc(c.name)}</option>`).join('')}</optgroup>`).join('')}</select></div>
          <div class="field" style="margin:0"><label class="f" for="f-user">人(名前の一部・ID)</label><input id="f-user" type="text" autocomplete="off" placeholder="例: あさごろも"></div>
          <div class="field" style="margin:0"><label class="f" for="f-from">から</label><input id="f-from" type="date"></div>
          <div class="field" style="margin:0"><label class="f" for="f-to">まで</label><input id="f-to" type="date"></div></div>
          <div class="acts" style="margin-top:12px"><button class="btn sm" id="f-go" type="button">🔍 検索</button><button class="btn ghost sm" id="f-clear" type="button">フィルターをクリア</button><button class="btn ghost sm" id="rf" type="button">🔄 更新</button><button class="btn ghost sm" id="csv" type="button">CSVで出力</button><button class="btn sm" id="imp" type="button">過去の分を、取り込む</button></div>
          <p class="hint" id="sum"></p><div id="tbl"></div><div class="acts" id="moreWrap" style="margin-top:10px" hidden><button class="btn" id="more" type="button">もっと見る</button></div></div>`;
      const $ = (id) => el.querySelector(id);
      const fillActions = () => { $('#f-action').innerHTML = `<option value="">すべて</option>${actionOpts().map((a) => `<option value="${a.code}">${esc(a.label)}</option>`).join('')}`; $('#f-action').value = F.action; };
      const dayMs = (d, add = 0) => (d ? new Date(`${d}T00:00:00+09:00`).getTime() + add * 86400000 : ''); // 日本時間の日付
      const draw = () => {
        $('#sum').textContent = `記録 ${info.count}件${info.oldest ? ` ・ いちばん古い: ${new Date(info.oldest).toLocaleDateString('ja-JP')}` : ''}${info.import?.status === 'running' ? ` ・ 取り込み中… ${info.import.scanned}件` : ''}`;
        $('#imp').disabled = info.import?.status === 'running'; $('#imp').textContent = info.import?.status === 'running' ? `取り込み中… ${info.import.scanned}件` : info.import?.status === 'done' ? '過去の分を、取り込み直す' : '過去の分を、取り込む';
        $('#tbl').innerHTML = rows.length ? `<div style="overflow-x:auto"><table class="al-t" style="width:100%;min-width:680px"><tr><th>日時</th><th>種類</th><th>実行した人</th><th>対象</th><th>内容</th></tr>${rows.map((r) => `<tr><td style="white-space:nowrap">${when(r.at)}</td><td>${esc(r.label)}</td><td title="${esc(r.actor_id ?? '')}">${esc(r.actor ?? r.actor_id ?? '—')}</td><td title="${esc(r.target_id ?? '')}">${esc(r.target ?? r.target_id ?? '')}${r.channel ? ` #${esc(r.channel)}` : ''}</td><td>${esc(r.detail ?? '')}${r.reason ? `<br><span class="mut">理由: ${esc(r.reason)}</span>` : ''}</td></tr>`).join('')}</table></div>` : '<p class="hint">当てはまる記録は、ありません。</p>';
        $('#moreWrap').hidden = !more;
      };
      const params = (q) => { for (const [k, v] of Object.entries({ cat: F.cat, action: F.action, channel: F.channel, user: F.user.trim(), from: dayMs(F.from), to: dayMs(F.to, 1) })) if (v !== '') q.set(k, v); return q; }; // to は、その日の終わりまで
      const load = async (append = false, fresh = false) => {
        const last = rows.at(-1), q = params(new URLSearchParams({ limit: '50', ...(fresh ? { fresh: '1' } : {}) }));
        if (append && last) { q.set('before_at', last.at); q.set('before_id', last.id); }
        const r = await api(`/list?${q}`); rows = append ? rows.concat(r.rows) : r.rows; more = r.hasMore; draw();
      };
      const apply = () => { rows = []; load(); };
      // 入力しただけでは、検索しない。「検索」ボタン(または、人の欄で Enter)で、絞り込む
      const read = () => { F.cat = $('#f-cat').value; F.action = $('#f-action').value; F.channel = $('#f-channel').value; F.user = $('#f-user').value; F.from = $('#f-from').value; F.to = $('#f-to').value; };
      const go = () => { read(); apply(); };
      $('#f-cat').onchange = () => { const keep = $('#f-action').value; fillActions(); if (actionOpts().some((a) => String(a.code) === keep)) $('#f-action').value = keep; };
      $('#f-go').onclick = go;
      // 更新: 最後に検索した条件のまま、先頭から読み直す。件数も、名前も、最新にする
      $('#rf').onclick = async () => { const b = $('#rf'); b.disabled = true; b.textContent = '更新中…'; try { Object.assign(info, await api('/info')); rows = []; await load(false, true); } finally { b.disabled = false; b.textContent = '🔄 更新'; } };
      $('#csv').onclick = () => { location.href = `/api/guilds/${gid}/f/auditlog/export.csv?${params(new URLSearchParams())}`; }; // 最後に検索した条件で、ダウンロードする(最大2万件)
      $('#f-user').onkeydown = (e) => { if (e.key === 'Enter') go(); };
      $('#f-clear').onclick = () => { Object.keys(F).forEach((k) => (F[k] = '')); for (const id of ['#f-cat', '#f-channel', '#f-user', '#f-from', '#f-to']) $(id).value = ''; fillActions(); apply(); };
      $('#more').onclick = () => load(true);
      $('#imp').onclick = async () => { try { await api('/import', { method: 'POST', body: { replace: info.import?.status === 'done' } }); } catch (e) { return; } info.import = { status: 'running', scanned: 0 }; draw(); tick(); }; // 取り込み済みのときは、すでにある記録も、新しい中身で上書きする(取り込み直し)
      const tick = () => { clearTimeout(poll); poll = setTimeout(async () => { if (!el.isConnected) return; Object.assign(info, await api('/info')); if (info.import?.status === 'running') { draw(); tick(); } else await load(); }, 2500); };
      fillActions(); await load(); if (info.import?.status === 'running') tick();
    },
  }, {
    id: 'roles', title: 'ロールの権限', icon: 'shield',
    async render(el, { api, esc, pageHeader }) {
      const r = await api('/roles'), danger = new Set(r.danger);
      const chip = (t) => `<span style="display:inline-block;margin:2px 4px 2px 0;padding:2px 9px;border-radius:999px;font-size:12.5px;border:1px solid ${danger.has(t) ? 'var(--err,#c0392b)' : 'var(--line)'};${danger.has(t) ? 'color:var(--err,#c0392b);font-weight:700' : ''}">${esc(t)}</span>`;
      el.innerHTML = `<style>.rp summary{cursor:pointer;display:flex;gap:10px;align-items:center;flex-wrap:wrap;padding:6px 0}.rp{border-bottom:1px solid var(--line);padding:2px 0}.rp .dot{width:12px;height:12px;border-radius:50%;flex:none}</style>
        ${pageHeader('ロールの権限', 'ロールごとの、いまの権限を見られます。上のロールほど、サーバーの中で位が高いロールです。')}
        <div class="card"><div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:10px;align-items:end">
          <div class="field" style="margin:0"><label class="f" for="rp-q">ロール名</label><input id="rp-q" type="text" autocomplete="off" placeholder="名前の一部"></div>
          <div class="field" style="margin:0"><label class="f" for="rp-p">この権限を持つロール</label><select id="rp-p"><option value="">指定しない</option>${r.all.map((t) => `<option value="${esc(t)}">${esc(t)}</option>`).join('')}</select></div>
          <div class="field" style="margin:0"><label class="f" for="rp-d">危険な権限</label><select id="rp-d"><option value="">すべてのロール</option><option value="1">持つロールだけ</option></select></div></div>
          <p class="hint" id="rp-sum"></p><div id="rp-list"></div></div>`;
      const $ = (id) => el.querySelector(id);
      const draw = () => {
        const q = $('#rp-q').value.trim().toLowerCase(), p = $('#rp-p').value, d = $('#rp-d').value === '1';
        const list = r.roles.filter((x) => (!q || x.name.toLowerCase().includes(q)) && (!p || x.admin || x.perms.includes(p)) && (!d || x.admin || x.perms.some((t) => danger.has(t))));
        $('#rp-sum').textContent = `${list.length} / ${r.roles.length} ロール${p ? '(管理者のロールは、すべての権限を持つので、含みます)' : ''}`;
        $('#rp-list').innerHTML = list.map((x) => { const dg = x.perms.filter((t) => danger.has(t));
          return `<details class="rp"><summary><span class="dot" style="background:${x.color ?? 'var(--line)'}"></span><b>${esc(x.name)}</b><span class="mut">${x.members}人 ・ 権限 ${x.perms.length}個</span>${x.admin ? '<span class="badge warn">管理者(すべての権限)</span>' : ''}${x.managed ? '<span class="badge mut">BOT・連携</span>' : ''}${dg.length && !x.admin ? `<span class="badge warn">危険な権限 ${dg.length}</span>` : ''}</summary>
            <div style="padding:4px 0 10px 22px">${x.perms.length ? x.perms.map(chip).join('') : '<span class="mut">権限は、ありません</span>'}</div></details>`; }).join('') || '<p class="hint">当てはまるロールは、ありません。</p>';
      };
      for (const id of ['#rp-q']) $(id).oninput = draw; $('#rp-p').onchange = draw; $('#rp-d').onchange = draw;
      draw();
    },
  }, {
    id: 'rolemembers', title: 'ロールの人', icon: 'list',
    async render(el, { api, esc, pageHeader, gid }) {
      const rl = await api('/roles');
      const when = (t) => (t ? new Date(t).toLocaleDateString('ja-JP') : '—');
      let cur = null;
      el.innerHTML = `<style>.rm-t th,.rm-t td{text-align:left;vertical-align:top;padding:8px 10px}.rm-t td{overflow-wrap:anywhere}</style>
        ${pageHeader('ロールの人', 'ロールを持っている人の一覧を見られます。')}
        <div class="card"><div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:10px;align-items:end">
          <div class="field" style="margin:0"><label class="f" for="rm-r">ロール</label><select id="rm-r"><option value="">選んでください</option>${rl.roles.map((x) => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join('')}</select></div>
          <div class="field" style="margin:0"><label class="f" for="rm-q">名前で探す</label><input id="rm-q" type="text" autocomplete="off" placeholder="名前の一部・ID"></div></div>
          <div class="acts" style="margin-top:12px"><button class="btn ghost sm" id="rm-re" type="button" hidden>🔄 更新</button><button class="btn ghost sm" id="rm-csv" type="button" hidden>CSVで出力</button></div>
          <p class="hint" id="rm-sum"></p><div id="rm-list" style="overflow-x:auto"></div></div>`;
      const $ = (id) => el.querySelector(id);
      const draw = () => {
        if (!cur) { $('#rm-sum').textContent = ''; $('#rm-list').innerHTML = ''; $('#rm-csv').hidden = true; $('#rm-re').hidden = true; return; }
        const q = $('#rm-q').value.trim().toLowerCase(), list = cur.members.filter((m) => !q || m.name.toLowerCase().includes(q) || m.id.includes(q));
        $('#rm-csv').hidden = false; $('#rm-re').hidden = false;
        $('#rm-sum').textContent = `${cur.role.name} ・ ${cur.members.length}人${cur.checkedCount != null ? `(サーバーの全員 ${cur.checkedCount}人と照らし合わせ済み ${new Date(cur.checkedAt).toLocaleTimeString('ja-JP')})` : '(サーバーの全員とは、まだ照らし合わせていません)'}${cur.stale ? '(⚠ 最新の人の一覧を読み込めませんでした。抜けた人が残っているかもしれません。もう一度開き直してください)' : ''}${q ? `(${list.length}人が、当てはまります)` : ''} ・ 「ロールを取った日」は、Lumiが記録している分だけです`;
        $('#rm-list').innerHTML = list.length ? `<table class="rm-t" style="width:100%;min-width:560px"><tr><th>名前</th><th>サーバーに入った日</th><th>ロールを取った日</th></tr>${list.map((m) => `<tr><td title="${esc(m.id)}">${esc(m.name)}${m.bot ? ' <span class="badge mut">BOT</span>' : ''}</td><td>${when(m.joinedAt)}</td><td>${when(m.obtainedAt)}</td></tr>`).join('')}</table>` : '<p class="hint">当てはまる人は、いません。</p>';
      };
      const load = async (id) => { cur = null; draw(); if (!id) return; $('#rm-sum').textContent = '読み込み中…'; try { cur = await api(`/roles/${encodeURIComponent(id)}/members`); } catch { $('#rm-sum').textContent = ''; } draw(); };
      $('#rm-r').onchange = (e) => load(e.target.value);
      $('#rm-re').onclick = () => load($('#rm-r').value); // いまの状態を、読み直す
      $('#rm-q').oninput = draw;
      $('#rm-csv').onclick = () => { if (cur) location.href = `/api/guilds/${gid}/f/auditlog/roles/${encodeURIComponent(cur.role.id)}/members.csv`; };
    },
  }, {
    id: 'rolechannels', title: '見られるチャンネル', icon: 'list',
    async render(el, { api, esc, pageHeader, gid }) {
      const rl = await api('/roles');
      let cur = null, mode = 'role', last = '';
      el.innerHTML = `${pageHeader('見られるチャンネル', 'ロール、または人を選ぶと、見られるチャンネルを、カテゴリごとに出します。チャンネルを押すと、そのチャンネルを見られるロールと人を出します。')}
        <div class="card"><div class="acts" style="margin-bottom:10px"><button class="btn sm" id="rc-m-role" type="button">ロールで調べる</button><button class="btn ghost sm" id="rc-m-user" type="button">人で調べる</button></div>
          <div id="rc-choose"></div>
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px;align-items:end">
          <div class="field" style="margin:0" id="rc-role-f"><label class="f" for="rc-r">ロール</label><select id="rc-r"><option value="">選んでください</option>${rl.roles.map((x) => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join('')}</select></div>
          <div class="field" style="margin:0" id="rc-user-f" hidden><label class="f" for="rc-u">人(名前の一部・ID)</label><input id="rc-u" type="text" autocomplete="off" placeholder="例: あさごろも"></div>
          <div class="field" style="margin:0"><label class="f" for="rc-q">チャンネル名で探す</label><input id="rc-q" type="text" autocomplete="off"></div></div>
          <div class="acts" style="margin-top:12px"><button class="btn ghost sm" id="rc-re" type="button" hidden>🔄 更新</button><button class="btn ghost sm" id="rc-csv" type="button" hidden>CSVで出力</button></div>
          <p class="hint" id="rc-sum"></p><div id="rc-list"></div>
          <div id="rc-v" style="margin-top:18px"></div></div>`;
      const $ = (id) => el.querySelector(id);
      const showViewers = async (cid) => {
        $('#rc-v').innerHTML = '<p class="hint">読み込み中…</p>';
        let v; try { v = await api(`/channels/${encodeURIComponent(cid)}/viewers`); } catch { $('#rc-v').innerHTML = ''; return; }
        const dot = (c) => `<i style="width:10px;height:10px;border-radius:50%;background:${c ?? 'var(--line)'};display:inline-block"></i>`;
        $('#rc-v').innerHTML = `<h3 style="margin:0 0 4px">${esc(v.channel.kind.split(' ')[0])} ${esc(v.channel.name)} を見られる人</h3>
          <p class="hint">${v.everyone ? '⚠ @everyone(全員)が見られる設定です。サーバーの全員が、見られます。' : `ロール ${v.roles.length}個 ・ 人 ${v.memberCount.toLocaleString()}人`}${v.stale ? ' ・ ⚠ 最新の人の一覧を読み込めませんでした' : ''} ・ 人は、そのチャンネルの、個人ごとの設定と、その人の全部のロールを合わせた結果です。ロールは、そのロールだけで見られるものです</p>
          <h4 style="margin:12px 0 6px">見られるロール</h4>
          <div style="display:flex;flex-wrap:wrap;gap:6px">${v.roles.map((r) => `<span style="display:inline-flex;align-items:center;gap:6px;padding:3px 11px;border-radius:999px;border:1px solid var(--line);font-size:13px">${dot(r.color)}${esc(r.name)}<span class="mut"> ${r.members.toLocaleString()}人</span>${r.admin ? ' <span class="badge warn">管理者</span>' : ''}</span>`).join('') || '<span class="mut">ありません</span>'}</div>
          <h4 style="margin:14px 0 6px">見られる人</h4>
          <div class="field" style="max-width:320px"><label class="f" for="rc-vq">名前・ロールで探す</label><input id="rc-vq" type="text" autocomplete="off"></div><p class="hint" id="rc-vs"></p><div id="rc-vl" style="overflow-x:auto"></div>`;
        const drawM = () => {
          const q = $('#rc-vq').value.trim().toLowerCase(), list = v.members.filter((m) => !q || m.name.toLowerCase().includes(q) || m.id.includes(q) || m.roles.some((r) => r.toLowerCase().includes(q)));
          $('#rc-vs').textContent = `${list.length.toLocaleString()}人${v.memberCount > v.members.length ? `(画面には、${v.members.length.toLocaleString()}人まで)` : ''}`;
          $('#rc-vl').innerHTML = list.length ? `<table style="width:100%;min-width:480px"><tr><th style="text-align:left">名前</th><th style="text-align:left">持っているロール</th></tr>${list.map((m) => `<tr><td style="vertical-align:top" title="${esc(m.id)}">${esc(m.name)}${m.bot ? ' <span class="badge mut">BOT</span>' : ''}${m.owner ? ' <span class="badge warn">持ち主</span>' : ''}</td><td style="overflow-wrap:anywhere">${esc(m.roles.join(' / ')) || '<span class="mut">なし</span>'}</td></tr>`).join('')}</table>` : '<p class="hint">当てはまる人は、いません。</p>';
        };
        $('#rc-vq').oninput = drawM; drawM();
        $('#rc-v').scrollIntoView?.({ block: 'nearest' });
      };
      const draw = () => {
        $('#rc-csv').hidden = $('#rc-re').hidden = !cur;
        if (!cur) { $('#rc-sum').textContent = ''; $('#rc-list').innerHTML = ''; return; }
        const q = $('#rc-q').value.trim().toLowerCase();
        $('#rc-sum').textContent = `${cur.role.name} ・ 見られるチャンネル ${cur.visible} / ${cur.total}${cur.admin ? ' ・ このロールは「管理者」の権限があるので、全部のチャンネルを見られます' : ''} ・ ${mode === 'role' ? 'ロール単体の権限で調べています(個人ごとの設定や、ほかのロールは、含みません)' : cur.owner ? 'サーバーの持ち主なので、全部のチャンネルを見られます' : 'この人の、全部のロールと、個人ごとの設定を、合わせた結果です'}`;
        const groups = cur.groups.map((g) => ({ ...g, channels: g.channels.filter((c) => !q || c.name.toLowerCase().includes(q)) })).filter((g) => g.channels.length);
        $('#rc-list').innerHTML = groups.map((g) => `<h3 style="margin:14px 0 6px">${esc(g.name)}</h3><div style="display:flex;flex-wrap:wrap;gap:6px">${g.channels.map((c) => `<button type="button" data-ch="${esc(c.id)}" class="btn ghost sm" style="font-weight:400" title="${esc(c.kind)}${c.act ? '' : ' ・ 見るだけ'} ・ 押すと、このチャンネルを見られる人を出します">${esc(c.kind.split(' ')[0])} ${esc(c.name)}${c.act ? '' : ' <span class="mut">(見るだけ)</span>'}</button>`).join('')}</div>`).join('') || '<p class="hint">当てはまるチャンネルは、ありません。</p>';
      };
      $('#rc-list').onclick = (e) => { const b = e.target.closest?.('[data-ch]'); if (b) showViewers(b.dataset.ch); };
      const load = async (id) => {
        cur = null; $('#rc-v').innerHTML = ''; $('#rc-choose').innerHTML = ''; draw(); if (!id) return; $('#rc-sum').textContent = '読み込み中…';
        try {
          const r = mode === 'role' ? await api(`/roles/${encodeURIComponent(id)}/channels`) : await api(`/member-channels?user=${encodeURIComponent(id)}`);
          if (r.choices) { $('#rc-sum').textContent = ''; $('#rc-choose').innerHTML = `<p class="hint">当てはまる人が、${r.choices.length}人以上います。選んでください。</p><div class="acts">${r.choices.map((c) => `<button class="btn ghost sm" data-id="${esc(c.id)}" type="button">${esc(c.label)}</button>`).join('')}</div>`; return; }
          cur = r; last = id;
        } catch { $('#rc-sum').textContent = ''; }
        draw();
      };
      const setMode = (m) => { mode = m; cur = null; draw(); $('#rc-choose').innerHTML = ''; $('#rc-role-f').hidden = m !== 'role'; $('#rc-user-f').hidden = m !== 'user'; $('#rc-m-role').className = `btn sm${m === 'role' ? '' : ' ghost'}`; $('#rc-m-user').className = `btn sm${m === 'user' ? '' : ' ghost'}`; };
      $('#rc-m-role').onclick = () => setMode('role'); $('#rc-m-user').onclick = () => setMode('user');
      $('#rc-r').onchange = (e) => load(e.target.value);
      $('#rc-u').onkeydown = (e) => { if (e.key === 'Enter') load($('#rc-u').value.trim()); };
      $('#rc-choose').onclick = (e) => { const id = e.target.dataset?.id; if (id) { $('#rc-u').value = id; load(id); } };
      $('#rc-re').onclick = () => load(mode === 'role' ? $('#rc-r').value : last || $('#rc-u').value.trim());
      $('#rc-q').oninput = draw;
      $('#rc-csv').onclick = () => { if (!cur) return; location.href = mode === 'role' ? `/api/guilds/${gid}/f/auditlog/roles/${encodeURIComponent(cur.role.id)}/channels.csv` : `/api/guilds/${gid}/f/auditlog/member-channels.csv?user=${encodeURIComponent(cur.role.id)}`; };
    },
  }, {
    id: 'memberroles', title: '人のロール', icon: 'list',
    async render(el, { api, esc, pageHeader }) {
      const rl = await api('/roles');
      const when = (t) => (t ? new Date(t).toLocaleDateString('ja-JP') : null);
      let cur = null;
      el.innerHTML = `${pageHeader('人のロール', 'ある人が、どのロールを持っているかを、いまの状態で調べます。')}
        <div class="card"><div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px;align-items:end">
          <div class="field" style="margin:0"><label class="f" for="mr-u">人(名前の一部・ID)</label><input id="mr-u" type="text" autocomplete="off" placeholder="例: あさごろも"></div>
          <div class="acts"><button class="btn sm" id="mr-go" type="button">🔍 調べる</button><button class="btn ghost sm" id="mr-re" type="button" hidden>🔄 更新</button></div></div>
          <div id="mr-choose"></div><div id="mr-out"></div></div>`;
      const $ = (id) => el.querySelector(id);
      const show = () => {
        if (!cur) { $('#mr-out').innerHTML = ''; return; }
        const has = new Map(cur.roles.map((r) => [r.id, r]));
        $('#mr-out').innerHTML = `<h3 style="margin:16px 0 4px">${esc(cur.label)}${cur.bot ? ' <span class="badge mut">BOT</span>' : ''}</h3>
          <p class="hint">${cur.joinedAt ? `サーバーに入った日: ${esc(when(cur.joinedAt))} ・ ` : ''}ロール ${cur.roles.length}個(位の高い順)。「取った日」は、Lumiが記録している分だけです。</p>
          <div class="field" style="max-width:360px"><label class="f" for="mr-c">このロールを持っているか、確かめる</label><select id="mr-c"><option value="">選んでください</option>${rl.roles.filter((x) => x.name !== '@everyone(全員)').map((x) => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join('')}</select></div>
          <p id="mr-ans" style="font-weight:700;margin:6px 0 12px"></p>
          <div>${cur.roles.length ? cur.roles.map((r) => `<span style="display:inline-flex;align-items:center;gap:6px;margin:3px 6px 3px 0;padding:3px 11px;border-radius:999px;border:1px solid var(--line);font-size:13px"><i style="width:10px;height:10px;border-radius:50%;background:${r.color ?? 'var(--line)'};display:inline-block"></i>${esc(r.name)}${r.obtainedAt ? `<span class="mut"> ${esc(when(r.obtainedAt))}</span>` : ''}</span>`).join('') : '<span class="mut">ロールは、ありません</span>'}</div>`;
        $('#mr-c').onchange = (e) => { const id = e.target.value, r = has.get(id), name = rl.roles.find((x) => x.id === id)?.name; $('#mr-ans').innerHTML = !id ? '' : r ? `✅ 持っています(${esc(name)})${r.obtainedAt ? ` ・ 取った日: ${esc(when(r.obtainedAt))}` : ''}` : `❌ 持っていません(${esc(name)})`; };
      };
      let last = '';
      const run = async (q) => {
        $('#mr-choose').innerHTML = ''; cur = null; show();
        try {
          const r = await api(`/member-roles?user=${encodeURIComponent(q)}`);
          if (r.choices) { $('#mr-choose').innerHTML = `<p class="hint" style="margin-top:10px">当てはまる人が、${r.choices.length}人以上います。選んでください。</p><div class="acts">${r.choices.map((c) => `<button class="btn ghost sm" data-id="${esc(c.id)}" type="button">${esc(c.label)}</button>`).join('')}</div>`; return; }
          cur = r; last = q; $('#mr-re').hidden = false; show();
        } catch { /* 理由は、画面の上に出る */ }
      };
      $('#mr-go').onclick = () => run($('#mr-u').value.trim());
      $('#mr-re').onclick = () => last && run(last); // 同じ人を、読み直す
      $('#mr-u').onkeydown = (e) => { if (e.key === 'Enter') run($('#mr-u').value.trim()); };
      $('#mr-choose').onclick = (e) => { const id = e.target.dataset?.id; if (id) { $('#mr-u').value = id; run(id); } };
    },
  }, {
    id: 'messages', title: '発言の検索', icon: 'list',
    async render(el, { api, esc, toast, pageHeader, gid }) {
      const jst = (d, add = 0) => new Date(`${d}T00:00:00+09:00`).getTime() + add * 86400000; // 日本時間の日付
      const ymd = (ms) => new Date(ms + 9 * 3600_000).toISOString().slice(0, 10);
      const when = (t) => new Date(t).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
      let poll;
      el.innerHTML = `<style>.ms-t th,.ms-t td{text-align:left;vertical-align:top;padding:8px 10px}.ms-t td:nth-child(1),.ms-t td:nth-child(2){white-space:nowrap}.ms-t td:nth-child(3){overflow-wrap:anywhere;min-width:240px;white-space:pre-wrap}</style>
        ${pageHeader('発言の検索', '特定の人の発言を、期間を決めて、全チャンネルの履歴から集めます。結果は、終わってから15分だけ残り、そのあと消えます(データベースには、保存しません)。')}
        <div class="card"><div id="ms-warn"></div><div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px;align-items:end">
          <div class="field" style="margin:0"><label class="f" for="ms-u">人(名前の一部・ID)</label><input id="ms-u" type="text" autocomplete="off" placeholder="例: あさごろも"></div>
          <div class="field" style="margin:0"><label class="f" for="ms-f">から</label><input id="ms-f" type="date"></div>
          <div class="field" style="margin:0"><label class="f" for="ms-t">まで</label><input id="ms-t" type="date"></div></div>
          <div id="ms-choose"></div>
          <div class="acts" style="margin-top:12px"><button class="btn sm" id="ms-go" type="button">🔍 検索</button><button class="btn ghost sm" id="ms-stop" type="button" hidden>止める</button><button class="btn ghost sm" id="ms-csv" type="button" hidden>CSVで出力</button></div>
          <p class="hint" id="ms-sum"></p><div id="ms-list" style="overflow-x:auto"></div></div>`;
      const $ = (id) => el.querySelector(id);
      $('#ms-t').value = ymd(Date.now()); $('#ms-f').value = ymd(Date.now() - 7 * 86400000);
      const run = async (userText) => {
        $('#ms-choose').innerHTML = '';
        try {
          const r = await api('/msg/search', { method: 'POST', body: { user: userText, from: jst($('#ms-f').value), to: jst($('#ms-t').value, 1) } }); // 「まで」の日の終わりまで
          if (r.choices) { $('#ms-choose').innerHTML = `<p class="hint" style="margin-top:10px">当てはまる人が、${r.choices.length}人以上います。選んでください。</p><div class="acts">${r.choices.map((c) => `<button class="btn ghost sm" data-id="${esc(c.id)}" type="button">${esc(c.label)}</button>`).join('')}</div>`; return; }
          tick(0);
        } catch { /* 理由は、画面の上に出る */ }
      };
      $('#ms-go').onclick = () => run($('#ms-u').value);
      $('#ms-u').onkeydown = (e) => { if (e.key === 'Enter') run($('#ms-u').value); };
      $('#ms-choose').onclick = (e) => { const id = e.target.dataset?.id; if (id) { $('#ms-u').value = id; run(id); } };
      $('#ms-stop').onclick = async () => { await api('/msg/cancel', { method: 'POST' }); tick(500); };
      $('#ms-csv').onclick = () => { location.href = `/api/guilds/${gid}/f/auditlog/msg/export.csv`; };
      const draw = (st) => {
        const j = st.job;
        $('#ms-warn').innerHTML = st.intent ? '' : '<p class="hint" style="color:var(--bad,#c0392b)">発言の本文を読めません。環境変数 MESSAGE_CONTENT_INTENT=1 が必要です(Developer Portal の「MESSAGE CONTENT INTENT」を先にオンにします)。</p>';
        $('#ms-stop').hidden = j?.status !== 'running'; $('#ms-csv').hidden = !j?.kept; $('#ms-go').disabled = j?.status === 'running';
        if (!j) { $('#ms-sum').textContent = ''; $('#ms-list').innerHTML = ''; return; }
        const notes = { results: `見つかった発言が多いので、新しい ${j.kept}件までです`, scan: '読むメッセージが多すぎたので、途中で止めました(期間を短くしてください)', time: '時間がかかりすぎたので、途中で止めました(期間を短くしてください)' };
        $('#ms-sum').textContent = `${j.userLabel} ・ ${new Date(j.from).toLocaleDateString('ja-JP')} 〜 ${new Date(j.to - 1).toLocaleDateString('ja-JP')} ・ ${j.status === 'running' ? `調べています… ${j.done} / ${j.total || '?'} チャンネル(${j.scanned.toLocaleString()}件を読みました)` : j.status === 'error' ? `失敗しました: ${j.error}` : j.status === 'stopped' ? '止めました' : `${j.scanned.toLocaleString()}件を読みました`} ・ 発言 ${j.found}件${j.truncated ? ` ・ ${notes[j.truncated]}` : ''}${j.shown < j.kept ? ` ・ 画面には、新しい ${j.shown}件だけ(CSVには、全部)` : ''}`;
        $('#ms-list').innerHTML = j.results.length ? `<table class="ms-t" style="width:100%;min-width:560px"><tr><th>日時</th><th>チャンネル</th><th>内容</th><th></th></tr>${j.results.map((r) => `<tr><td>${when(r.at)}</td><td>#${esc(r.channel)}</td><td>${r.reply ? '<span class="mut">(返信)</span> ' : ''}${esc(r.content) || '<span class="mut">(本文なし)</span>'}${r.files.length ? `<br><span class="mut">添付: ${esc(r.files.join(' / '))}</span>` : ''}</td><td><a href="${esc(r.url)}" target="_blank" rel="noopener">開く</a></td></tr>`).join('')}</table>` : (j.status === 'running' ? '' : '<p class="hint">当てはまる発言は、ありませんでした。</p>');
      };
      const tick = (wait = 2000) => { clearTimeout(poll); poll = setTimeout(async () => { if (!el.isConnected) return; const st = await api('/msg/status'); draw(st); if (st.job?.status === 'running') tick(); }, wait); };
      const st0 = await api('/msg/status'); draw(st0); if (st0.job?.status === 'running') tick();
    },
  }, {
    id: 'speakers', title: 'チャンネルの発言者', icon: 'list',
    async render(el, { api, esc, toast, pageHeader, gid }) {
      const jst = (d, add = 0) => new Date(`${d}T00:00:00+09:00`).getTime() + add * 86400000;
      const ymd = (ms) => new Date(ms + 9 * 3600_000).toISOString().slice(0, 10);
      const when = (t) => new Date(t).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
      const chs = await api('/speakers/channels');
      let poll;
      const box = (c, bold) => `<label class="rolepick"><input type="checkbox" value="${c.id}"><span class="rolename"${bold ? ' style="font-weight:700"' : ''}>${bold ? '' : '#'}${esc(c.name)}</span></label>`;
      el.innerHTML = `<style>.sp-t th,.sp-t td{text-align:left;vertical-align:top;padding:8px 10px}.sp-t td{overflow-wrap:anywhere}.sp-t td:nth-child(2),.sp-t td:nth-child(3),.sp-t td:nth-child(4){white-space:nowrap}</style>
        ${pageHeader('チャンネルの発言者', '選んだチャンネルで、期間のうちに、発言した人の一覧を、Discordの履歴から集めます。結果は、終わってから15分だけ残り、そのあと消えます(データベースには、保存しません)。')}
        <div class="card"><div id="sp-warn"></div><p class="hint">カテゴリを選ぶと、その中のチャンネルとスレッドも、集めます。人ごとに、新しい発言の内容を、50件まで見られます(内容は、全体で5000件まで)。</p>
          ${chs.groups.map((g) => `<h3 style="margin:14px 0 6px">${g.id ? box({ id: g.id, name: g.name }, true) : esc(g.name)}</h3><div class="rolegrid">${g.channels.map((c) => box(c)).join('') || '<span class="mut">チャンネルなし</span>'}</div>`).join('')}
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px;align-items:end;margin-top:16px">
            <div class="field" style="margin:0"><label class="f" for="sp-f">から</label><input id="sp-f" type="date"></div>
            <div class="field" style="margin:0"><label class="f" for="sp-t">まで</label><input id="sp-t" type="date"></div></div>
          <div class="acts" style="margin-top:12px"><button class="btn sm" id="sp-go" type="button">🔍 集める</button><button class="btn ghost sm" id="sp-stop" type="button" hidden>止める</button><button class="btn ghost sm" id="sp-csv" type="button" hidden>人の一覧をCSVで出力</button><button class="btn ghost sm" id="sp-mcsv" type="button" hidden>発言の内容をCSVで出力</button><button class="btn sm" id="sp-acsv" type="button" hidden>期間内の全メッセージをCSVで出力</button></div>
          <div id="sp-cols" hidden style="margin-top:10px"><span class="hint">人の一覧CSVに出す列:</span> ${[['name', '名前'], ['id', 'ID'], ['bot', 'BOT'], ['count', '発言の数'], ['first', '最初の発言'], ['last', '最後の発言'], ['channels', 'チャンネル']].map(([k, n]) => `<label class="rolepick" style="display:inline-flex;margin-right:10px"><input type="checkbox" data-col="${k}" checked><span class="rolename">${n}</span></label>`).join('')}</div>
          <p class="hint" id="sp-sum"></p><div id="sp-list" style="overflow-x:auto"></div>
          <div id="sp-tl-box" hidden><h3 style="margin:18px 0 6px">発言の内容(新しい順)</h3><div class="field" style="max-width:320px"><label class="f" for="sp-q">名前・内容で絞り込む</label><input id="sp-q" type="text" autocomplete="off"></div><p class="hint" id="sp-tl-sum"></p><div id="sp-tl"></div></div></div>`;
      const $ = (id) => el.querySelector(id);
      let lastJob = null;
      const drawTl = () => {
        const j = lastJob, q = $('#sp-q').value.trim().toLowerCase();
        $('#sp-tl-box').hidden = !j?.timeline?.length;
        if (!j?.timeline?.length) return;
        const list = j.timeline.filter((m) => !q || m.userName.toLowerCase().includes(q) || m.userId.includes(q) || m.content.toLowerCase().includes(q) || m.channel.toLowerCase().includes(q));
        $('#sp-tl-sum').textContent = `${j.timelineTotal}件${j.msgsCut ? '(多いので、5000件で止めました。期間を短くしてください)' : ''}${j.timeline.length < j.timelineTotal ? ` ・ 画面には、新しい ${j.timeline.length}件まで(CSVには、全部)` : ''}${q ? ` ・ 絞り込み ${list.length}件` : ''}`;
        $('#sp-tl').innerHTML = list.map((m) => `<div style="margin:8px 0;padding-bottom:8px;border-bottom:1px solid var(--line);white-space:pre-wrap;overflow-wrap:anywhere"><b>${esc(m.userName)}</b> <span class="mut">${when(m.at)} #${esc(m.channel)}</span> <a href="${esc(m.url)}" target="_blank" rel="noopener">開く</a><br>${esc(m.content) || '<span class="mut">(本文なし)</span>'}${m.files.length ? `<br><span class="mut">添付: ${esc(m.files.join(' / '))}</span>` : ''}</div>`).join('') || '<p class="hint">当てはまる発言は、ありません。</p>';
      };
      $('#sp-q').oninput = drawTl;
      $('#sp-t').value = ymd(Date.now()); $('#sp-f').value = ymd(Date.now() - 7 * 86400000);
      const draw = (st) => {
        const j = st.job;
        $('#sp-stop').hidden = j?.status !== 'running'; $('#sp-csv').hidden = !j?.userCount; $('#sp-cols').hidden = !j?.userCount; $('#sp-mcsv').hidden = !j?.userCount; $('#sp-acsv').hidden = !j?.allRows; $('#sp-acsv').textContent = `期間内の全メッセージをCSVで出力(${(j?.allRows ?? 0).toLocaleString()}件)`; $('#sp-go').disabled = j?.status === 'running';
        $('#sp-warn').innerHTML = st.intent ? '' : '<p class="hint" style="color:var(--bad,#c0392b)">発言の本文を読めません(人と回数だけ出ます)。内容も見るには、環境変数 MESSAGE_CONTENT_INTENT=1 が必要です。</p>';
        lastJob = j; if (j?.status !== 'running') drawTl(); // 集めている間は、作り直さない(読みづらくなるため)
        if (!j) { $('#sp-sum').textContent = ''; $('#sp-list').innerHTML = ''; return; }
        const notes = { scan: '読むメッセージが多すぎたので、途中で止めました(期間を短くしてください)', time: '時間がかかりすぎたので、途中で止めました(期間を短くしてください)' };
        $('#sp-sum').textContent = `${j.channels.length > 3 ? `${j.channels.slice(0, 3).join('、')} ほか` : j.channels.join('、')} ・ ${new Date(j.from).toLocaleDateString('ja-JP')} 〜 ${new Date(j.to - 1).toLocaleDateString('ja-JP')} ・ ${j.status === 'running' ? `調べています… ${j.done} / ${j.total || '?'} チャンネル(${j.scanned.toLocaleString()}件を読みました)` : j.status === 'error' ? `失敗しました: ${j.error}` : j.status === 'stopped' ? '止めました' : `${j.scanned.toLocaleString()}件を読みました`} ・ 発言した人 ${j.userCount}人${j.truncated ? ` ・ ${notes[j.truncated]}` : ''}${j.users.length < j.userCount ? ` ・ 画面には、${j.users.length}人まで(CSVには、全員)` : ''}`;
        $('#sp-list').innerHTML = j.users.length ? `<table class="sp-t" style="width:100%;min-width:560px"><tr><th>名前</th><th>発言の数</th><th>最初の発言</th><th>最後の発言</th><th>チャンネル</th></tr>${j.users.map((u) => `<tr><td title="${esc(u.id)}">${esc(u.name)}${u.bot ? ' <span class="badge mut">BOT</span>' : ''}</td><td>${u.count}</td><td>${when(u.first)}</td><td>${when(u.last)}</td><td>${esc(u.channels.map((c) => `#${c}`).join(' '))}</td></tr><tr><td colspan="5" style="padding-top:0"><details><summary class="mut" style="cursor:pointer">内容を見る(新しい ${u.msgs.length}件まで)</summary>${u.msgs.map((m) => `<div style="margin:6px 0;white-space:pre-wrap;overflow-wrap:anywhere"><span class="mut">${when(m.at)} #${esc(m.channel)}</span> ${esc(m.content) || '<span class="mut">(本文なし)</span>'}${m.files.length ? ` <span class="mut">添付: ${esc(m.files.join(' / '))}</span>` : ''} <a href="${esc(m.url)}" target="_blank" rel="noopener">開く</a></div>`).join('') || '<span class="mut">内容は、残していません</span>'}</details></td></tr>`).join('')}</table>` : (j.status === 'running' ? '' : '<p class="hint">発言した人は、いませんでした。</p>');
      };
      const tick = (wait = 2000) => { clearTimeout(poll); poll = setTimeout(async () => { if (!el.isConnected) return; const st = await api('/speakers/status'); draw(st); if (st.job?.status === 'running') tick(); }, wait); };
      $('#sp-go').onclick = async () => {
        try { await api('/speakers/start', { method: 'POST', body: { channels: [...el.querySelectorAll('input:checked')].map((i) => i.value), from: jst($('#sp-f').value), to: jst($('#sp-t').value, 1) } }); tick(0); } catch { /* 理由は、画面の上に出る */ }
      };
      $('#sp-stop').onclick = async () => { await api('/speakers/cancel', { method: 'POST' }); tick(500); };
      $('#sp-acsv').onclick = () => { location.href = `/api/guilds/${gid}/f/auditlog/speakers/all.csv`; };
      $('#sp-mcsv').onclick = () => { location.href = `/api/guilds/${gid}/f/auditlog/speakers/messages.csv`; };
      $('#sp-csv').onclick = () => {
        const cols = [...el.querySelectorAll('[data-col]:checked')].map((i) => i.dataset.col);
        if (!cols.length) return toast('出す列を、1つ以上、選んでください');
        location.href = `/api/guilds/${gid}/f/auditlog/speakers/export.csv?cols=${cols.join(',')}`;
      };
      const st0 = await api('/speakers/status'); draw(st0); if (st0.job?.status === 'running') tick();
    },
  }, {
    id: 'exclude', title: '除外するチャンネル', icon: 'shield',
    async render(el, { api, esc, toast, pageHeader }) {
      const r = await api('/exclude'), picked = new Set(r.selected);
      const box = (c, bold) => `<label class="rolepick"><input type="checkbox" value="${c.id}" ${picked.has(c.id) ? 'checked' : ''}><span class="rolename"${bold ? ' style="font-weight:700"' : ''}>${bold ? '' : '#'}${esc(c.name)}</span></label>`;
      el.innerHTML = `${pageHeader('除外するチャンネル', '選んだチャンネルの記録は、監査ログの一覧に出しません。カテゴリを選ぶと、その中のチャンネルとスレッドも、出しません。')}
        <div class="card"><p class="hint">除外するのは、そのチャンネルでの「メッセージ削除」と、そのチャンネルの「作成・変更・削除・権限の変更」です。記録そのものは残るので、あとで外せば、また出ます。</p>
          ${r.groups.map((g) => `<h3 style="margin:14px 0 6px">${g.id ? '' : ''}${g.id ? box({ id: g.id, name: g.name }, true) : esc(g.name)}</h3><div class="rolegrid">${g.channels.map((c) => box(c)).join('') || '<span class="mut">チャンネルなし</span>'}</div>`).join('')}
          <div class="acts" style="margin-top:16px"><button class="btn" id="save" type="button">保存</button></div></div>`;
      el.querySelector('#save').onclick = async () => { await api('/exclude', { method: 'PUT', body: { ids: [...el.querySelectorAll('input:checked')].map((i) => i.value) } }); toast('保存しました'); };
    },
  }, {
    id: 'actions', title: '見る操作の種類', icon: 'shield',
    async render(el, { api, esc, toast, pageHeader }) {
      const r = await api('/actions'), picked = new Set(r.selected);
      el.innerHTML = `${pageHeader('見る操作の種類', '一覧に出す操作を、ひとつずつ選べます。外した操作は、一覧に出しません。')}
        <div class="card"><p class="hint">記録そのものは残るので、あとで選び直せば、また出ます。</p>
          ${r.groups.map((g) => `<h3 style="margin:14px 0 6px">${esc(g.name)}</h3><div class="rolegrid">${g.actions.map((a) => `<label class="rolepick"><input type="checkbox" value="${a.code}" ${picked.has(a.code) ? 'checked' : ''}><span class="rolename">${esc(a.label)}</span></label>`).join('')}</div>`).join('')}
          <div class="acts" style="margin-top:16px"><button class="btn" id="save" type="button">保存</button></div></div>`;
      el.querySelector('#save').onclick = async () => { await api('/actions', { method: 'PUT', body: { codes: [...el.querySelectorAll('input:checked')].map((i) => Number(i.value)) } }); toast('保存しました'); };
    },
  }],
});
