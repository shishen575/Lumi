import { mountApi } from './api.js';
import { superchatCommand } from './commands.js';

export default {
  name: 'superchat',
  title: 'スパチャ',
  ui: '/dashboard/features/superchat.js',
  commands: [superchatCommand],
  help: '`/superchat` で、通貨のコインを添えて、メッセージを送れます(YouTubeのスパチャのように、金額で色が変わる目立つ表示になります)。コインは、相手の手持ちに入ります(手数料がかかる設定のときは、その分を引いた額)。管理者がダッシュボードの「スパチャ」でオンにしたサーバーで使えます。通貨機能のオンも必要です。',
  register({ router }) { mountApi(router); },
};
