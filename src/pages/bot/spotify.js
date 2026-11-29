// Spotify 一次性授权，拿 refresh token（没有数据库，所以拿到后由你手动填进环境变量）。
//   1. 打开 /bot/spotify?key=<BOT_SECRET> → 跳到 Spotify 授权页
//   2. 同意后跳回这里，页面上显示「授权时刻.refresh token」
//   3. 把它填进 Vercel 的 SPOTIFY_REFRESH_TOKEN，重新部署
// Spotify 应用里登记的 Redirect URI 必须是 https://<本站域名>/bot/spotify。
// refresh token 的有效期是 6 个月，到期后重做一遍。
import { sameSecret } from '../../lib/bot/core.js'
import { authorized, botContext, text } from '../../lib/bot/http.js'

async function stateFor(secret) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`spotify:${secret}`))
  return [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, '0')).join('')
}

export async function GET(Astro) {
  const { config } = botContext(Astro)
  if (!config.secret || !config.spotifyClientId || !config.spotifyClientSecret)
    return text('先在 Vercel 里设置 BOT_SECRET、SPOTIFY_CLIENT_ID、SPOTIFY_CLIENT_SECRET，再重新部署。', 503)

  const redirectUri = `${Astro.url.origin}/bot/spotify`
  const state = await stateFor(config.secret)
  const code = Astro.url.searchParams.get('code')

  if (!code) {
    if (!authorized(Astro, config))
      return text('需要 ?key=<BOT_SECRET>', 401)
    const auth = new URL('https://accounts.spotify.com/authorize')
    auth.search = new URLSearchParams({
      client_id: config.spotifyClientId,
      response_type: 'code',
      redirect_uri: redirectUri,
      scope: 'user-library-read',
      state,
    }).toString()
    // 不用 Response.redirect：它的响应头不可修改，站点的中间件再往上加缓存头时会抛错（500）。
    return new Response(null, { status: 302, headers: { 'location': auth.toString(), 'cache-control': 'no-store' } })
  }

  if (!sameSecret(Astro.url.searchParams.get('state'), state))
    return text('state 不匹配：请从 /bot/spotify?key=… 重新开始。', 401)

  const res = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: {
      'authorization': `Basic ${btoa(`${config.spotifyClientId}:${config.spotifyClientSecret}`)}`,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok || !data.refresh_token)
    return text(`换取 token 失败：${data.error_description || data.error || res.status}`, 502)

  // 前面的数字是此刻的时间：机器人只发这个时刻之后收藏的歌，以前的收藏不会被翻出来。
  return text([
    '授权成功。把下面这一整行（数字、点、后面的字符都要）填进 Vercel 的环境变量 SPOTIFY_REFRESH_TOKEN，然后重新部署：',
    '',
    `${Date.now()}.${data.refresh_token}`,
    '',
    '从现在起收藏的歌才会同步，以前的收藏不会发。',
    '这个 token 能读取你的 Spotify 收藏，不要发给别人。它 6 个月后过期，到时重新打开本页面即可。',
  ].join('\n'))
}
