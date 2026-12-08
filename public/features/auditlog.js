// 監査ログ(ロール・メンバー・チャンネル・メッセージ削除)
Dash.registerTab({
  name: 'auditlog', title: '監査ログ',
  pages: [{
    id: 'list', title: '監査ログ', icon: 'list',
    async render(el, { api, esc, pageHeader }) {
      const [info, acts, chs] = await Promise.all([api('/info'), api('/actions'), api('/exclude')]);
      const F = { cat: '', action: '', channel: '', user: '', from: '', to: '' }; let rows = [], more = false, timer, poll;
      const when = (t) => new Date(t).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
      const actionOpts = () => acts.groups.filter((g) => !F.cat || g.cat === F.cat).flatMap((g) => g.actions);
      // 画面の骨組みは、1回だけ作る(入力の途中で、描き直さない)。表だけを、書き換える
      el.innerHTML = `${pageHeader('監査ログ', `ロール・メンバー・チャンネル・メッセージ削除を、記録しています(${info.days}日ぶん)。`)}
        ${info.canView ? '' : '<div class="card"><p class="hint" style="color:var(--bad,#c0392b)">BOTに「監査ログを表示」の権限がないので、記録されません。</p></div>'}
        <div class="card"><div class="acts" style="flex-wrap:wrap;gap:8px">
          <select id="f-cat" aria-label="種類"><option value="">種類: すべて</option>${Object.entries(info.cats).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}</select>
          <select id="f-action" aria-label="操作"></select>
          <select id="f-channel" aria-label="チャンネル"><option value="">チャンネル: すべて</option>${chs.groups.map((g) => `<optgroup label="${esc(g.name)}">${g.channels.map((c) => `<option value="${c.id}">#${esc(c.name)}</option>`).join('')}</optgroup>`).join('')}</select>
          <input id="f-user" type="search" placeholder="人(名前の一部・ID)" aria-label="人" style="min-width:150px">
          <label class="hint">から <input id="f-from" type="date"></label><label class="hint">まで <input id="f-to" type="date"></label>
          <button class="btn ghost sm" id="f-clear" type="button">クリア</button>
          <button class="btn" id="imp" type="button">過去の分を、取り込む</button></div>
          <p class="hint" id="sum"></p><div id="tbl"></div><div class="acts" id="moreWrap" style="margin-top:10px" hidden><button class="btn" id="more" type="button">もっと見る</button></div></div>`;
      const $ = (id) => el.querySelector(id);
      const fillActions = () => { $('#f-action').innerHTML = `<option value="">操作: すべて</option>${actionOpts().map((a) => `<option value="${a.code}">${esc(a.label)}</option>`).join('')}`; $('#f-action').value = F.action; };
      const dayMs = (d, add = 0) => (d ? new Date(`${d}T00:00:00+09:00`).getTime() + add * 86400000 : ''); // 日本時間の日付
      const draw = () => {
        $('#sum').textContent = `記録 ${info.count}件${info.oldest ? ` ・ いちばん古い: ${new Date(info.oldest).toLocaleDateString('ja-JP')}` : ''}${info.import?.status === 'running' ? ` ・ 取り込み中… ${info.import.scanned}件` : ''}`;
        $('#imp').disabled = info.import?.status === 'running'; $('#imp').textContent = info.import?.status === 'running' ? `取り込み中… ${info.import.scanned}件` : '過去の分を、取り込む';
        $('#tbl').innerHTML = rows.length ? `<table><tr><th>日時</th><th>種類</th><th>実行した人</th><th>対象</th><th>内容</th></tr>${rows.map((r) => `<tr><td>${when(r.at)}</td><td>${esc(r.label)}</td><td>${esc(r.actor ?? r.actor_id ?? '—')}</td><td>${esc(r.target ?? r.target_id ?? '')}${r.channel ? ` #${esc(r.channel)}` : ''}</td><td>${esc(r.detail ?? '')}${r.reason ? `<br><span class="mut">理由: ${esc(r.reason)}</span>` : ''}</td></tr>`).join('')}</table>` : '<p class="hint">当てはまる記録は、ありません。</p>';
        $('#moreWrap').hidden = !more;
      };
      const load = async (append = false) => {
        const last = rows.at(-1), q = new URLSearchParams({ limit: '50' });
        for (const [k, v] of Object.entries({ cat: F.cat, action: F.action, channel: F.channel, user: F.user.trim(), from: dayMs(F.from), to: dayMs(F.to, 1) })) if (v !== '') q.set(k, v); // to は、その日の終わりまで
        if (append && last) { q.set('before_at', last.at); q.set('before_id', last.id); }
        const r = await api(`/list?${q}`); rows = append ? rows.concat(r.rows) : r.rows; more = r.hasMore; draw();
      };
      const apply = () => { rows = []; load(); };
      $('#f-cat').onchange = (e) => { F.cat = e.target.value; if (F.action && !actionOpts().some((a) => String(a.code) === F.action)) F.action = ''; fillActions(); apply(); };
      $('#f-action').onchange = (e) => { F.action = e.target.value; apply(); };
      $('#f-channel').onchange = (e) => { F.channel = e.target.value; apply(); };
      $('#f-user').oninput = (e) => { F.user = e.target.value; clearTimeout(timer); timer = setTimeout(apply, 400); };
      $('#f-from').onchange = (e) => { F.from = e.target.value; apply(); };
      $('#f-to').onchange = (e) => { F.to = e.target.value; apply(); };
      $('#f-clear').onclick = () => { Object.keys(F).forEach((k) => (F[k] = '')); for (const id of ['#f-cat', '#f-channel', '#f-user', '#f-from', '#f-to']) $(id).value = ''; fillActions(); apply(); };
      $('#more').onclick = () => load(true);
      $('#imp').onclick = async () => { try { await api('/import', { method: 'POST' }); } catch (e) { return; } info.import = { status: 'running', scanned: 0 }; draw(); tick(); };
      const tick = () => { clearTimeout(poll); poll = setTimeout(async () => { if (!el.isConnected) return; Object.assign(info, await api('/info')); if (info.import?.status === 'running') { draw(); tick(); } else await load(); }, 2500); };
      fillActions(); await load(); if (info.import?.status === 'running') tick();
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
