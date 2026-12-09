import { ChannelType } from 'discord.js';
import { getSettings, setSettings, recentLog, totals, DEFAULT_TIERS } from './store.js';

/** router は /api/guilds/:gid/f/superchat に載っていて、req.guild が使える */
export function mountApi(router) {
  router.get('/settings', (req, res) => res.json({ ...getSettings(req.guild.id), defaults: DEFAULT_TIERS }));
  router.put('/settings', (req, res) => res.json(setSettings(req.guild.id, req.body ?? {})));
  router.get('/channels', (req, res) => res.json([...req.guild.channels.cache.values()].filter((c) => c.type === ChannelType.GuildText || c.type === ChannelType.GuildAnnouncement).sort((a, b) => a.rawPosition - b.rawPosition).map((c) => ({ id: c.id, name: c.name }))));
  router.get('/log', (req, res) => {
    const g = req.guild, name = (id) => { const m = g.members.cache.get(id); return m ? m.displayName : id; };
    res.json({ totals: totals(g.id), log: recentLog(g.id).map((r) => ({ at: r.at, from: name(r.from_id), to: name(r.to_id), amount: r.amount, fee: r.fee, message: r.message })) });
  });
}
