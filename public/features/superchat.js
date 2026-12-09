// スパチャ: コインを添えて、目立つメッセージを送る
Dash.registerTab({
  name: 'superchat', title: 'スパチャ',
  pages: [{
    id: 'settings', title: 'スパチャの設定', icon: 'coin',
    async render(el, { api, esc, toast, pageHeader }) {
      const [st, chs, lg] = await Promise.all([api('/settings'), api('/channels'), api('/log')]);
      let tiers = st.tiers.map((t) => ({ ...t }));
      const when = (t) => new Date(t).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
      el.innerHTML = `${pageHeader('スパチャの設定', '`/superchat` で、通貨のコインを添えて、メッセージを送れます。金額で色が変わる、目立つ表示になります。コインは、送った人から引かれ、相手の手持ちに入ります。通貨機能も、オンにしてください。')}
        <div class="card"><label class="sw"><input type="checkbox" id="en" ${st.enabled ? 'checked' : ''}><i></i><span><b>このサーバーで、スパチャを使う</b><small>オフのときは、/superchat は使えません。</small></span></label></div>
        <div class="card"><h2>表示と金額</h2><div class="grid2">
          <div class="field"><label class="f" for="ch">表示するチャンネル</label><select id="ch"><option value="">コマンドを使ったチャンネル</option>${chs.map((c) => `<option value="${esc(c.id)}" ${c.id === st.channelId ? 'selected' : ''}>#${esc(c.name)}</option>`).join('')}</select></div>
          <div class="field"><label class="f" for="fee">手数料(%)</label><input id="fee" type="number" min="0" max="50" value="${st.feePct}"></div>
          <div class="field"><label class="f" for="mn">最低の金額</label><input id="mn" type="number" min="1" value="${st.minAmount}"></div>
          <div class="field"><label class="f" for="mx">最高の金額</label><input id="mx" type="number" min="1" value="${st.maxAmount}"></div>
          <div class="field"><label class="f" for="ml">メッセージの最大の長さ(0〜200)</label><input id="ml" type="number" min="0" max="200" value="${st.maxMessage}"></div></div>
          <p class="hint">手数料は、送った金額から引かれます(相手には、残りが入ります)。通貨の「予算」がオンのときは、手数料は予算に入ります。オフのときは、消えます。</p></div>
        <div class="card"><h2>金額の段階と色</h2><p class="hint">金額が「この金額以上」になると、その色になります。いちばん大きい段階が使われます。</p><div id="tiers"></div>
          <div class="acts" style="margin-top:8px"><button class="btn ghost sm" id="add" type="button">段階を追加</button></div></div>
        <div class="acts"><button class="btn" id="save" type="button">保存</button></div>
        <div class="card"><h2>最近のスパチャ</h2><p class="hint">全部で ${lg.totals.n.toLocaleString()}件 ・ 合計 ${lg.totals.amount.toLocaleString()} ・ 手数料の合計 ${lg.totals.fee.toLocaleString()}</p>
          ${lg.log.length ? `<div style="overflow-x:auto"><table style="width:100%;min-width:480px"><tr><th style="text-align:left">日時</th><th style="text-align:left">送った人</th><th style="text-align:left">相手</th><th style="text-align:left">金額</th><th style="text-align:left">メッセージ</th></tr>${lg.log.map((r) => `<tr><td>${when(r.at)}</td><td>${esc(r.from)}</td><td>${esc(r.to)}</td><td>${r.amount.toLocaleString()}</td><td style="overflow-wrap:anywhere">${esc(r.message ?? '')}</td></tr>`).join('')}</table></div>` : '<p class="hint">まだ、ありません。</p>'}</div>`;
      const q = (x) => el.querySelector(x);
      const drawTiers = () => {
        q('#tiers').innerHTML = tiers.map((t, i) => `<div style="display:flex;gap:8px;align-items:center;margin:6px 0;flex-wrap:wrap"><input type="color" data-c="${i}" value="${esc(t.color)}" aria-label="色"><span>金額が</span><input type="number" min="1" data-m="${i}" value="${t.min}" style="width:130px" aria-label="この金額以上"><span>以上</span><input type="text" maxlength="20" data-l="${i}" value="${esc(t.label)}" placeholder="呼び名(省略できます)" style="width:170px"><button class="btn danger sm" type="button" data-d="${i}">削除</button></div>`).join('');
        q('#tiers').querySelectorAll('[data-c]').forEach((x) => (x.oninput = () => { tiers[+x.dataset.c].color = x.value; }));
        q('#tiers').querySelectorAll('[data-m]').forEach((x) => (x.oninput = () => { tiers[+x.dataset.m].min = Number(x.value); }));
        q('#tiers').querySelectorAll('[data-l]').forEach((x) => (x.oninput = () => { tiers[+x.dataset.l].label = x.value; }));
        q('#tiers').querySelectorAll('[data-d]').forEach((x) => (x.onclick = () => { if (tiers.length <= 1) return toast('段階は、1つ以上、必要です'); tiers.splice(+x.dataset.d, 1); drawTiers(); }));
      };
      drawTiers();
      q('#add').onclick = () => { if (tiers.length >= 10) return toast('段階は、10個までです'); tiers.push({ min: (tiers.at(-1)?.min ?? 0) * 2 || 100, label: '', color: '#1e88e5' }); drawTiers(); };
      q('#save').onclick = async () => {
        await api('/settings', { method: 'PUT', body: { enabled: q('#en').checked, channelId: q('#ch').value || null, feePct: Number(q('#fee').value), minAmount: Number(q('#mn').value), maxAmount: Number(q('#mx').value), maxMessage: Number(q('#ml').value), tiers } });
        toast('保存しました');
      };
    },
  }],
});
