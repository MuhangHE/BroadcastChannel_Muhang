// Telegram webhook：机器人收到的每条消息、每次按钮点击都会 POST 到这里。
import { handleUpdate, sameSecret } from '../../lib/bot/core.js'
import { botContext, json } from '../../lib/bot/http.js'

export async function POST(Astro) {
  const ctx = botContext(Astro)
  if (!ctx.config.token || !ctx.config.secret || !ctx.config.channel)
    return json({ ok: false, error: '机器人还没配置（BOT_TOKEN / BOT_SECRET / CHANNEL）' }, 503)
  if (!sameSecret(Astro.request.headers.get('x-telegram-bot-api-secret-token'), ctx.config.secret))
    return json({ ok: false }, 401)

  try {
    await handleUpdate(await Astro.request.json(), ctx)
  }
  catch (err) {
    // 始终回 200：回错误码的话 Telegram 会反复重投同一条 update。
    console.error('[bot]', err)
  }
  return json({ ok: true })
}
