// 監査ログ(ロール・メンバー・チャンネル・メッセージ削除)
Dash.registerTab({
  name: 'auditlog', title: '監査ログ',
  pages: [{
    id: 'list', title: '監査ログ', icon: 'list',
    async render(el, { api, esc, pageHeader }) {
      const info = await api('/info'); let cat = '', rows = [], more = false, timer;
      const when = (t) => new Date(t).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
      const draw = () => {
        el.innerHTML = `${pageHeader('監査ログ', `ロール・メンバー・チャンネル・メッセージ削除を、記録しています(${info.days}日ぶん)。`)}
          ${info.canView ? '' : '<div class="card"><p class="hint" style="color:var(--bad,#c0392b)">BOTに「監査ログを表示」の権限がないので、記録されません。</p></div>'}
          <div class="card"><div class="acts"><select id="cat"><option value="">すべて</option>${Object.entries(info.cats).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}</select>
            <button class="btn" id="imp" type="button" ${info.import?.status === 'running' ? 'disabled' : ''}>${info.import?.status === 'running' ? `取り込み中… ${info.import.scanned}件` : '過去の分を、取り込む'}</button>
            <span class="hint">記録 ${info.count}件${info.oldest ? ` ・ いちばん古い: ${esc(new Date(info.oldest).toLocaleDateString('ja-JP'))}` : ''}</span></div>
            ${rows.length ? `<table><tr><th>日時</th><th>種類</th><th>実行した人</th><th>対象</th><th>内容</th></tr>${rows.map((r) => `<tr><td>${when(r.at)}</td><td>${esc(r.label)}</td><td>${esc(r.actor ?? r.actor_id ?? '—')}</td><td>${esc(r.target ?? r.target_id ?? '')}${r.channel ? ` #${esc(r.channel)}` : ''}</td><td>${esc(r.detail ?? '')}${r.reason ? `<br><span class="mut">理由: ${esc(r.reason)}</span>` : ''}</td></tr>`).join('')}</table>` : '<p class="hint">まだ、記録がありません。(この機能を入れてから起きた操作が、記録されます)</p>'}
            ${more ? '<div class="acts" style="margin-top:10px"><button class="btn" id="more" type="button">もっと見る</button></div>' : ''}</div>`;
        const sel = el.querySelector('#cat'); sel.value = cat; sel.onchange = () => { cat = sel.value; rows = []; load(); };
        el.querySelector('#imp').onclick = async () => { try { await api('/import', { method: 'POST' }); } catch (e) { return; } poll(); };
        el.querySelector('#more')?.addEventListener('click', () => load(true));
      };
      const load = async (append = false) => {
        const last = rows.at(-1), q = new URLSearchParams({ limit: '50', ...(cat ? { cat } : {}), ...(append && last ? { before_at: last.at, before_id: last.id } : {}) });
        const r = await api(`/list?${q}`); rows = append ? rows.concat(r.rows) : r.rows; more = r.hasMore; draw();
      };
      const poll = () => { clearTimeout(timer); timer = setTimeout(async () => { if (!el.isConnected) return; Object.assign(info, await api('/info')); if (info.import?.status === 'running') { poll(); draw(); } else await load(); }, 2500); };
      await load(); if (info.import?.status === 'running') poll();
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
