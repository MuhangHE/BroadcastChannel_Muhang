// 机器人各个接口共用的小工具：读配置、鉴权、统一的 JSON 响应。
import { getEnv } from '../env'
import { botConfig, fetchTitle, sameSecret, telegramApi } from './core.js'

export function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}

export function text(body, status = 200) {
  return new Response(body, {
    status,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
  })
}

export function readEnv(Astro) {
  return name => getEnv(import.meta.env, Astro, name) ?? globalThis.process?.env?.[name]
}

export function botContext(Astro) {
  const config = botConfig(readEnv(Astro))
  return { config, tg: telegramApi(config), fetchTitle }
}

// 密钥放在 Authorization: Bearer 里，或者 ?key= 里（浏览器里点开的那几个页面用）。
// Vercel 的定时任务会带 Bearer CRON_SECRET，所以把 CRON_SECRET 设成和 BOT_SECRET 一样即可。
export function authorized(Astro, config) {
  const header = Astro.request.headers.get('authorization') || ''
  const bearer = header.startsWith('Bearer ') ? header.slice(7) : ''
  return sameSecret(bearer, config.secret) || sameSecret(Astro.url.searchParams.get('key'), config.secret)
}
