// 一次性设置：打开 /bot/setup?key=<BOT_SECRET>，把 Telegram 的 webhook 指到本站，
// 并显示当前配置是否齐全。可以重复打开。
import { authorized, botContext, json } from '../../lib/bot/http.js'

export async function GET(Astro) {
  const { config, tg } = botContext(Astro)
  if (!config.token || !config.secret)
    return json({ ok: false, error: '先在 Vercel 里设置 BOT_TOKEN 和 BOT_SECRET，再重新部署' }, 503)
  if (!authorized(Astro, config))
    return json({ ok: false }, 401)

  const url = `${Astro.url.origin}/bot/telegram`
  try {
    await tg('setWebhook', { url, secret_token: config.secret, allowed_updates: ['message', 'callback_query'] })
    const me = await tg('getMe', {})
    return json({
      ok: true,
      webhook: url,
      bot: `@${me.username}`,
      channel: config.channel ? `@${config.channel}` : '缺 CHANNEL',
      owner: config.ownerId ? '已设置' : '缺 BOT_OWNER_ID：给机器人发任意一条消息，它会告诉你 ID',
      github: config.githubUser || '未配置（可选）',
      spotify: config.spotifyRefreshToken ? '已配置' : '未配置（可选）',
    })
  }
  catch (err) {
    return json({ ok: false, error: String(err.message || err) }, 502)
  }
}
