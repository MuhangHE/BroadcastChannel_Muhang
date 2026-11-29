// 定时轮询 GitHub star 与 Spotify 收藏，直接发到频道。
// 由 vercel.json 里的 cron 每天触发；也可以手动打开 /bot/poll?key=<BOT_SECRET>。
import { authorized, botContext, json } from '../../lib/bot/http.js'
import { pollAll } from '../../lib/bot/sources.js'

export async function GET(Astro) {
  const ctx = botContext(Astro)
  if (!ctx.config.token || !ctx.config.secret || !ctx.config.channel)
    return json({ ok: false, error: '机器人还没配置' }, 503)
  if (!authorized(Astro, ctx.config))
    return json({ ok: false }, 401)
  return json({ ok: true, results: await pollAll(ctx.config, { tg: ctx.tg }) })
}
