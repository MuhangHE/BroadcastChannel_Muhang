// 其它来源的投稿入口（Folo、快捷指令、脚本）：
//   POST /bot/ingest   Authorization: Bearer <BOT_SECRET>
//   { "url": "...", "title": "...", "note": "...", "type": "article" }
// 带 note 就直接发频道；不带就在 Telegram 私聊里问心得。
import { ingest } from '../../lib/bot/core.js'
import { authorized, botContext, json } from '../../lib/bot/http.js'

export async function POST(Astro) {
  const ctx = botContext(Astro)
  if (!ctx.config.token || !ctx.config.secret || !ctx.config.ownerId || !ctx.config.channel)
    return json({ ok: false, error: '机器人还没配置' }, 503)
  if (!authorized(Astro, ctx.config))
    return json({ ok: false }, 401)

  let body
  try {
    body = await Astro.request.json()
  }
  catch {
    return json({ ok: false, error: '请求体要是 JSON' }, 400)
  }
  try {
    return json({ ok: true, ...await ingest(body, ctx) })
  }
  catch (err) {
    return json({ ok: false, error: String(err.message || err) }, 400)
  }
}
