import { mountApi } from './api.js';
import { superchatCommand, superchatComponent } from './commands.js';
import { superchatRankingCommand, superchatRankingComponent } from './ranking.js';

export default {
  name: 'superchat',
  title: 'スパチャ',
  ui: '/dashboard/features/superchat.js',
  commands: [superchatCommand, superchatRankingCommand],
  components: [superchatComponent, superchatRankingComponent],
  help: '`/superchat` で、通貨のコインを添えて、メッセージを送れます(相手と金額を省くと、ボタンで選ぶ画面が出ます。`public:True` で、その画面を全員に見せられます)(YouTubeのスパチャのように、金額で色が変わる目立つ表示になります)。コインは、相手の手持ちに入ります(手数料がかかる設定のときは、その分を引いた額)。`/superchat-ranking` で、1日ごと・月ごと・今までの全部のランキング(もらった額・送った額)を見られます。管理者がダッシュボードの「スパチャ」でオンにしたサーバーで使えます。通貨機能のオンも必要です。',
  register({ router }) { mountApi(router); },
};
