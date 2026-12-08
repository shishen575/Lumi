import { Client, GatewayIntentBits, Partials, Events, Options } from 'discord.js';

export function createClient() {
  const intents = [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers, // 特権インテント(要有効化)
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.GuildMessageReactions,
    GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.GuildModeration, // 監査ログが作られたときのイベント(特権ではない)。ロール・メンバー・チャンネルなどの記録に使う
  ];
  // メッセージの本文を読む特権インテント。Developer Portal で「MESSAGE CONTENT INTENT」を先にONにして、
  // 環境変数 MESSAGE_CONTENT_INTENT=1 を設定したときだけ有効にする(ONにしていないのに要求すると、BOTが起動できない)
  if (process.env.MESSAGE_CONTENT_INTENT === '1') intents.push(GatewayIntentBits.MessageContent);
  const client = new Client({
    intents,
    partials: [Partials.Message, Partials.Channel, Partials.Reaction, Partials.User],
    // メッセージのキャッシュは、チャンネルごとに50件まで、30分たったら捨てる(メモリを抑える)。メンバーのキャッシュは、ロールの付与で使うので、削らない
    makeCache: Options.cacheWithLimits({ ...Options.DefaultMakeCacheSettings, MessageManager: 50 }),
    sweepers: { ...Options.DefaultSweeperSettings, messages: { interval: 300, lifetime: 1800 } },
  });
  client.once(Events.ClientReady, (c) => console.log(`Bot ready: ${c.user.tag} (${c.guilds.cache.size} servers)`));
  return client;
}
