// 不需要问心得的来源：GitHub star、Spotify 收藏。定时轮询，直接发到频道。
//
// 同样没有数据库：以频道本身为准。只看最近 48 小时内收藏的条目，
// 链接已经出现在频道里的就跳过。漏跑一次不会丢，多跑几次也不会重复。
//
// 每发一条，都在私聊里留一张「已发布」卡片：回复它就能给那条帖子补心得。

import { cleanTitle, notifyPublished, publish } from './core.js'

const WINDOW_MS = 48 * 60 * 60 * 1000
const MAX_PER_RUN = 8
const UA = 'Mozilla/5.0 (compatible; BroadcastChannelBot/1.0)'

const recent = (iso, now) => now - new Date(iso).getTime() < WINDOW_MS

// 频道里带某个 tag 的最近帖子（t.me 的公开预览页，原始 HTML）。
// 拿不到就抛错：宁可这次不发，也不要因为没法查重而重复发。
async function channelPosts(channel, tag, fetchImpl) {
  const res = await fetchImpl(`https://t.me/s/${channel}?q=${encodeURIComponent(`#${tag}`)}`, {
    headers: { 'user-agent': UA },
    signal: AbortSignal.timeout(8000),
  })
  if (!res.ok)
    throw new Error(`读不到频道预览页（${res.status}）`)
  return (await res.text()).toLowerCase()
}

// 发到频道，再在私聊里留卡片。卡片发不出去不影响帖子本身。
async function post(draft, config, tg) {
  const { link } = await publish(draft, { config, tg })
  try {
    await notifyPublished(draft, link, { config, tg })
  }
  catch (err) {
    console.error('[bot] 私聊通知失败', err)
  }
}

export async function pollGithub(config, { tg, fetchImpl = fetch, now = Date.now() }) {
  if (!config.githubUser)
    return { source: 'github', skipped: '没有配置 BOT_GITHUB_USER' }
  const res = await fetchImpl(`https://api.github.com/users/${encodeURIComponent(config.githubUser)}/starred?per_page=30&sort=created&direction=desc`, {
    headers: { 'accept': 'application/vnd.github.star+json', 'user-agent': UA },
    signal: AbortSignal.timeout(8000),
  })
  if (!res.ok)
    throw new Error(`GitHub star 列表读取失败（${res.status}）`)
  const fresh = (await res.json()).filter(s => s.starred_at && recent(s.starred_at, now)).reverse()
  if (!fresh.length)
    return { source: 'github', posted: [] }

  const seen = await channelPosts(config.channel, 'github', fetchImpl)
  const posted = []
  for (const { repo } of fresh) {
    if (posted.length >= MAX_PER_RUN || seen.includes(`github.com/${repo.full_name}`.toLowerCase()))
      continue
    await post({ type: 'tool', platform: 'github', title: repo.full_name, note: cleanTitle(repo.description), url: repo.html_url }, config, tg)
    posted.push(repo.full_name)
  }
  return { source: 'github', posted }
}

// SPOTIFY_REFRESH_TOKEN 的形状是「<授权时刻的毫秒数>.<refresh token>」（/bot/spotify 页面给的就是这个）。
// 授权时刻之前收藏的歌一律不发：开通同步不会把旧收藏翻出来。
// 第一次授权用的是不带时间的纯 token：以同步功能上线的时刻为界，同样不翻旧收藏。
export const SPOTIFY_SYNC_START = Date.parse('2026-11-29T09:00:00Z')

export function parseSpotifyToken(raw) {
  const m = /^(\d{13})\.(.+)$/.exec(String(raw ?? '').trim())
  return m ? { since: Number(m[1]), token: m[2] } : { since: SPOTIFY_SYNC_START, token: String(raw ?? '').trim() }
}

export async function spotifyAccessToken(config, fetchImpl = fetch) {
  const res = await fetchImpl('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: {
      'authorization': `Basic ${btoa(`${config.spotifyClientId}:${config.spotifyClientSecret}`)}`,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: parseSpotifyToken(config.spotifyRefreshToken).token }),
    signal: AbortSignal.timeout(8000),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok || !data.access_token)
    throw new Error(`Spotify 授权失效（${data.error_description || data.error || res.status}）：refresh token 每 6 个月要重新授权一次，打开 /bot/spotify 重做`)
  return data.access_token
}

export async function pollSpotify(config, { tg, fetchImpl = fetch, now = Date.now() }) {
  if (!config.spotifyClientId || !config.spotifyClientSecret || !config.spotifyRefreshToken)
    return { source: 'spotify', skipped: '没有配置 SPOTIFY_CLIENT_ID / SPOTIFY_CLIENT_SECRET / SPOTIFY_REFRESH_TOKEN' }
  const token = await spotifyAccessToken(config, fetchImpl)
  const res = await fetchImpl('https://api.spotify.com/v1/me/tracks?limit=30', {
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(8000),
  })
  if (!res.ok)
    throw new Error(`Spotify 收藏列表读取失败（${res.status}）`)
  const { since } = parseSpotifyToken(config.spotifyRefreshToken)
  const fresh = ((await res.json()).items || [])
    .filter(i => i.added_at && i.track?.id && recent(i.added_at, now) && new Date(i.added_at).getTime() > since)
    .reverse()
  if (!fresh.length)
    return { source: 'spotify', posted: [] }

  const seen = await channelPosts(config.channel, 'spotify', fetchImpl)
  const posted = []
  for (const { track } of fresh) {
    if (posted.length >= MAX_PER_RUN || seen.includes(`track/${track.id}`.toLowerCase()))
      continue
    const title = cleanTitle(`${track.name} – ${(track.artists || []).map(a => a.name).join(', ')}`)
    const url = track.external_urls?.spotify || `https://open.spotify.com/track/${track.id}`
    await post({ type: 'music', platform: 'spotify', title, note: '', url }, config, tg)
    posted.push(title)
  }
  return { source: 'spotify', posted }
}

// 逐个来源跑；一个失败不影响另一个，错误写进结果里。
export async function pollAll(config, deps) {
  const out = []
  for (const run of [pollGithub, pollSpotify]) {
    try {
      out.push(await run(config, deps))
    }
    catch (err) {
      out.push({ source: run === pollGithub ? 'github' : 'spotify', error: String(err.message || err) })
    }
  }
  return out
}
