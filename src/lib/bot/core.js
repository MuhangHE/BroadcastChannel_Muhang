// 输入记录机器人：把「分享一个链接」变成一条格式规范的频道帖子。
//
// 流程：给机器人发一个链接 → 它抓标题、猜类型，回一条「待发」消息 →
// 你回复这条消息写心得（或点按钮直接发）→ 它按发帖规则拼好，发到频道。
//
// 没有数据库：一条待发消息的全部状态都写在它自己的文字里，
// 回复和按钮回调到达时再从文字里解析出来。
//
// 发帖规则的权威版本在 Muhang.github.io 仓库的 tools/writer/POSTING.md，
// 这里的类型 tag 必须与那边的 TYPES 表一致。

export const TYPE_LABELS = {
  article: '文章',
  paper: '论文',
  video: '视频',
  podcast: '播客',
  book: '书籍',
  film: '影视',
  tool: '工具',
  music: '音乐',
  thought: '想法',
  life: '生活',
}
const LINK_TYPES = ['article', 'paper', 'video', 'podcast', 'book', 'film', 'tool', 'music']
const TEXT_TYPES = ['thought', 'life']

const MARK = '📥 待发'
const NO_NOTE = '（还没写：回复这条消息写心得，或点下面的按钮）'
const NO_TITLE = '（没抓到标题：回复时第一行写「标题：……」）'

export function botConfig(env) {
  const clean = v => String(v ?? '').trim()
  return {
    token: clean(env('BOT_TOKEN')),
    secret: clean(env('BOT_SECRET')),
    ownerId: clean(env('BOT_OWNER_ID')),
    channel: clean(env('CHANNEL')).replace(/^@/, ''),
    apiBase: clean(env('BOT_API_BASE')) || 'https://api.telegram.org',
    githubUser: clean(env('BOT_GITHUB_USER')),
    spotifyClientId: clean(env('SPOTIFY_CLIENT_ID')),
    spotifyClientSecret: clean(env('SPOTIFY_CLIENT_SECRET')),
    spotifyRefreshToken: clean(env('SPOTIFY_REFRESH_TOKEN')),
  }
}

// 常数时间比较，避免密钥被逐字符试出来。
export function sameSecret(a, b) {
  const x = String(a ?? '')
  const y = String(b ?? '')
  if (!x || x.length !== y.length)
    return false
  let diff = 0
  for (let i = 0; i < x.length; i++)
    diff |= x.charCodeAt(i) ^ y.charCodeAt(i)
  return diff === 0
}

export function telegramApi(config, fetchImpl = fetch) {
  return async (method, params) => {
    const res = await fetchImpl(`${config.apiBase}/bot${config.token}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(8000),
    })
    const data = await res.json().catch(() => ({}))
    if (!data.ok)
      throw new Error(`Telegram ${method} 失败：${data.description || res.status}`)
    return data.result
  }
}

// ---------- 链接 → 类型 ----------

const HOST_RULES = [
  [/(^|\.)(youtube\.com|youtu\.be)$/, 'video', 'youtube'],
  [/(^|\.)(bilibili\.com|b23\.tv)$/, 'video', 'bilibili'],
  [/(^|\.)github\.com$/, 'tool', 'github'],
  [/(^|\.)(podcasts\.apple\.com|xiaoyuzhoufm\.com|overcast\.fm|pca\.st)$/, 'podcast', ''],
  [/(^|\.)(doi\.org|arxiv\.org|biorxiv\.org|medrxiv\.org|nature\.com|science\.org|sciencedirect\.com|springer\.com|wiley\.com|cell\.com|pnas\.org|ieee\.org|optica\.org|spiedigitallibrary\.org|aip\.org|acs\.org|pubmed\.ncbi\.nlm\.nih\.gov|ncbi\.nlm\.nih\.gov|semanticscholar\.org)$/, 'paper', ''],
  [/(^|\.)(book\.douban\.com|goodreads\.com|weread\.qq\.com)$/, 'book', ''],
  [/(^|\.)(movie\.douban\.com|imdb\.com|letterboxd\.com)$/, 'film', ''],
]

export function guessType(url) {
  let u
  try {
    u = new URL(url)
  }
  catch {
    return { type: 'article', platform: '' }
  }
  const host = u.hostname.toLowerCase()
  if (/(^|\.)spotify\.com$/.test(host))
    return { type: /\/(episode|show)\//.test(u.pathname) ? 'podcast' : 'music', platform: 'spotify' }
  for (const [re, type, platform] of HOST_RULES) {
    if (re.test(host))
      return { type, platform }
  }
  return { type: 'article', platform: '' }
}

// 去掉分享时带上的追踪参数。
export function cleanUrl(url) {
  try {
    const u = new URL(url)
    for (const k of [...u.searchParams.keys()]) {
      if (/^utm_/i.test(k) || ['share_code', 'si', 'feature', 'spm', 'pp'].includes(k))
        u.searchParams.delete(k)
    }
    return u.toString()
  }
  catch {
    return url
  }
}

// 标题只占一行，也不能带 #：否则会被 Telegram 当成 tag，周报归栏就乱了。
export function cleanTitle(title) {
  return String(title ?? '')
    .replace(/\s+/g, ' ')
    .replace(/(\s+#[^\s#]+)+\s*$/u, '')
    .replace(/\s+-\s+YouTube$/i, '')
    .replace(/#/g, '＃')
    .trim()
    .slice(0, 200)
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'', nbsp: ' ' }
function decodeEntities(s) {
  return String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const code = e[1].toLowerCase() === 'x' ? Number.parseInt(e.slice(2), 16) : Number.parseInt(e.slice(1), 10)
      return code > 0 && code <= 0x10FFFF ? String.fromCodePoint(code) : m
    }
    return ENTITIES[e.toLowerCase()] ?? m
  })
}

function metaContent(html, key) {
  const tag = new RegExp(`<meta[^>]+(?:property|name)=["']${key}["'][^>]*>`, 'i').exec(html)?.[0]
  return tag ? /content=["']([^"']*)["']/i.exec(tag)?.[1] ?? '' : ''
}

// 抓标题：YouTube / Spotify 走 oEmbed（不用密钥），其余读网页的 og:title / <title>。
// 抓不到返回空串，由用户在回复里补。
export async function fetchTitle(url, fetchImpl = fetch) {
  const opts = { headers: { 'user-agent': 'Mozilla/5.0 (compatible; BroadcastChannelBot/1.0)', 'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8' }, redirect: 'follow', signal: AbortSignal.timeout(5000) }
  try {
    const host = new URL(url).hostname.toLowerCase()
    const oembed = /(^|\.)(youtube\.com|youtu\.be)$/.test(host)
      ? `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`
      : /(^|\.)spotify\.com$/.test(host)
          ? `https://open.spotify.com/oembed?url=${encodeURIComponent(url)}`
          : ''
    if (oembed) {
      const res = await fetchImpl(oembed, opts)
      if (res.ok)
        return cleanTitle((await res.json()).title)
    }
    const res = await fetchImpl(url, opts)
    if (!res.ok || !/html/i.test(res.headers.get('content-type') || ''))
      return ''
    const html = (await res.text()).slice(0, 300_000)
    const raw = metaContent(html, 'og:title') || metaContent(html, 'twitter:title') || /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] || ''
    return cleanTitle(decodeEntities(raw))
  }
  catch {
    return ''
  }
}

// ---------- 待发消息：写成文字 / 从文字读回 ----------

export function formatPrompt({ type, platform, title, url, note }) {
  const lines = [`${MARK} #${type}${platform ? ` #${platform}` : ''}`, `标题：${title || NO_TITLE}`]
  if (url)
    lines.push(`链接：${url}`)
  lines.push(`心得：${note || NO_NOTE}`)
  return lines.join('\n')
}

export function parsePrompt(text) {
  const lines = String(text ?? '').split('\n')
  if (!lines[0]?.startsWith(MARK))
    return null
  const tags = [...lines[0].matchAll(/#([a-z]+)/g)].map(m => m[1])
  const type = tags.find(t => t in TYPE_LABELS)
  if (!type)
    return null
  const noteAt = lines.findIndex(l => l.startsWith('心得：'))
  const head = noteAt < 0 ? lines : lines.slice(0, noteAt)
  const field = name => head.find(l => l.startsWith(`${name}：`))?.slice(name.length + 1).trim() ?? ''
  const title = field('标题')
  const note = noteAt < 0 ? '' : [lines[noteAt].slice(3), ...lines.slice(noteAt + 1)].join('\n').trim()
  return {
    type,
    platform: tags.find(t => t !== type) || '',
    title: title === NO_TITLE ? '' : title,
    url: field('链接'),
    note: note === NO_NOTE ? '' : note,
  }
}

function keyboard(draft) {
  const types = draft.url ? LINK_TYPES : TEXT_TYPES
  const buttons = types.filter(t => t !== draft.type).map(t => ({ text: TYPE_LABELS[t], callback_data: `t:${t}` }))
  const rows = []
  for (let i = 0; i < buttons.length; i += 4)
    rows.push(buttons.slice(i, i + 4))
  return {
    inline_keyboard: [
      [{ text: draft.note || !draft.url ? '✅ 发布' : '✅ 不写心得，直接发', callback_data: 'pub' }],
      ...rows,
      [{ text: '🗑 丢弃', callback_data: 'drop' }],
    ],
  }
}

// 频道帖子的最终文字：标题 + tag / 心得 / 链接（POSTING.md 的格式）。
export function composePost({ type, platform, title, note, url }) {
  let fallback = '无题'
  try {
    fallback = url ? new URL(url).hostname.replace(/^www\./, '') : fallback
  }
  catch {}
  const head = `${cleanTitle(title) || fallback} #${type}${platform ? ` #${platform}` : ''}`
  return [head, String(note ?? '').trim(), url].filter(Boolean).join('\n')
}

// 回复里可以顺手改标题和类型：
//   第一行写「标题：xxx」→ 换标题；开头写 #paper 之类 → 换类型；其余是心得。
export function applyReply(draft, replyText) {
  const next = { ...draft }
  let text = String(replyText ?? '').trim()
  const tag = /^#([a-z]+)\s*/.exec(text)
  if (tag && tag[1] in TYPE_LABELS) {
    if (tag[1] !== next.type) {
      next.type = tag[1]
      next.platform = next.url && guessType(next.url).type === next.type ? guessType(next.url).platform : ''
    }
    text = text.slice(tag[0].length)
  }
  const lines = text.split('\n')
  const title = /^(?:标题|title|t)\s*[:：]\s*(\S.*)$/i.exec(lines[0] ?? '')
  if (title) {
    next.title = cleanTitle(title[1])
    lines.shift()
  }
  const note = lines.join('\n').trim()
  if (note)
    next.note = note
  return next
}

// ---------- 处理 Telegram 的 update ----------

const URL_RE = /https?:\/\/[^\s<>"'）】]+/

function firstUrl(msg) {
  const text = msg.text || msg.caption || ''
  for (const e of msg.entities || msg.caption_entities || []) {
    if (e.type === 'text_link')
      return e.url
    if (e.type === 'url')
      return text.slice(e.offset, e.offset + e.length)
  }
  return URL_RE.exec(text)?.[0] ?? ''
}

const HELP = [
  '把链接发给我（YouTube、文章、论文、播客、GitHub……），我会抓标题、猜类型，回一条「待发」消息。',
  '',
  '• 回复那条消息 = 写心得，写完就发到频道',
  '• 回复的第一行写「标题：xxx」可以换标题，开头写 #paper 之类可以换类型',
  '• 链接后面直接跟一段话，这段话就是心得',
  '• 只发文字（没有链接）= 一条想法或生活帖',
].join('\n')

async function publish(draft, { config, tg }) {
  const sent = await tg('sendMessage', { chat_id: `@${config.channel}`, text: composePost(draft) })
  return `https://t.me/${config.channel}/${sent.message_id}`
}

// 把一条草稿交给主人确认：私聊里发一条带按钮的「待发」消息。
export async function sendPrompt(draft, { config, tg }) {
  return tg('sendMessage', {
    chat_id: config.ownerId,
    text: formatPrompt(draft),
    reply_markup: keyboard(draft),
    link_preview_options: { is_disabled: true },
  })
}

async function finish(draft, promptMsg, ctx) {
  const link = await publish(draft, ctx)
  await ctx.tg('editMessageText', {
    chat_id: promptMsg.chat.id,
    message_id: promptMsg.message_id,
    text: `✅ 已发布 #${draft.type}\n${draft.title || draft.url}\n${link}`,
    link_preview_options: { is_disabled: true },
  })
}

async function onCallback(query, ctx) {
  const { config, tg } = ctx
  const msg = query.message
  const draft = parsePrompt(msg?.text)
  const answer = text => tg('answerCallbackQuery', { callback_query_id: query.id, text })
  if (String(query.from?.id) !== config.ownerId || !draft)
    return answer('这条消息已经处理过了')

  if (query.data === 'drop') {
    await tg('deleteMessage', { chat_id: msg.chat.id, message_id: msg.message_id })
    return answer('已丢弃')
  }
  if (query.data === 'pub') {
    await finish(draft, msg, ctx)
    return answer('已发布')
  }
  const type = /^t:([a-z]+)$/.exec(query.data || '')?.[1]
  if (type && type in TYPE_LABELS) {
    const guessed = draft.url ? guessType(draft.url) : { type: '', platform: '' }
    const next = { ...draft, type, platform: guessed.type === type ? guessed.platform : '' }
    await tg('editMessageText', {
      chat_id: msg.chat.id,
      message_id: msg.message_id,
      text: formatPrompt(next),
      reply_markup: keyboard(next),
      link_preview_options: { is_disabled: true },
    })
    return answer(`类型改为 ${TYPE_LABELS[type]}`)
  }
  return answer('')
}

async function onMessage(msg, ctx) {
  const { config, tg } = ctx
  if (msg.chat?.type !== 'private')
    return
  const say = text => tg('sendMessage', { chat_id: msg.chat.id, text, link_preview_options: { is_disabled: true } })

  // 还没配置主人：只告诉对方自己的 ID，方便填环境变量，别的什么都不做。
  if (!config.ownerId)
    return say(`你的 Telegram ID 是 ${msg.from.id}。把它填进 Vercel 的环境变量 BOT_OWNER_ID 并重新部署，机器人就只听你的。`)
  if (String(msg.from?.id) !== config.ownerId)
    return

  const text = (msg.text || msg.caption || '').trim()
  if (/^\/(start|help)\b/.test(text))
    return say(HELP)

  // 回复一条待发消息 = 写心得并发布。
  const pending = parsePrompt(msg.reply_to_message?.text)
  if (pending && msg.reply_to_message.from?.is_bot) {
    if (!text)
      return say('心得要用文字回复。')
    return finish(applyReply(pending, text), msg.reply_to_message, ctx)
  }

  const url = firstUrl(msg)
  if (url) {
    const clean = cleanUrl(url)
    const note = text.replace(url, '').trim()
    const title = await ctx.fetchTitle(clean)
    return sendPrompt({ ...guessType(clean), title, url: clean, note }, ctx)
  }
  if (!text)
    return say('我只认文字和链接。带图的生活帖请直接发到频道。')

  // 没有链接的文字：一条想法。第一行当标题，其余当心得。
  const [first, ...rest] = text.split('\n')
  return sendPrompt({ type: 'thought', platform: '', title: cleanTitle(first), url: '', note: rest.join('\n').trim() }, ctx)
}

// ctx: { config, tg, fetchTitle }
export async function handleUpdate(update, ctx) {
  if (update.callback_query)
    return onCallback(update.callback_query, ctx)
  if (update.message)
    return onMessage(update.message, ctx)
}

// ---------- 其它来源直接投稿（Folo、快捷指令、脚本） ----------

// body: { url, title?, note?, type?, publish? }，也接受 Folo Actions 的 webhook
// 形状 { entry: { title, url }, feed, view }。
// 有心得（或 publish: true）就直接发频道；没有就在私聊里问。
export async function ingest(body, ctx) {
  const entry = body?.entry && typeof body.entry === 'object' ? body.entry : body ?? {}
  const rawUrl = String(entry.url ?? '').trim()
  const note = String(body?.note ?? '').trim()
  if (rawUrl && !/^https?:\/\//i.test(rawUrl))
    throw new Error('url 必须是 http(s) 链接')
  if (!rawUrl && !note && !entry.title)
    throw new Error('需要 url，或者 title / note')

  const url = rawUrl ? cleanUrl(rawUrl) : ''
  const guessed = url ? guessType(url) : { type: 'thought', platform: '' }
  const type = body?.type in TYPE_LABELS ? body.type : guessed.type
  const draft = {
    type,
    platform: guessed.type === type ? guessed.platform : '',
    title: cleanTitle(entry.title) || (url ? await ctx.fetchTitle(url) : ''),
    url,
    note,
  }
  if (note || body?.publish === true)
    return { mode: 'published', link: await publish(draft, ctx) }
  await sendPrompt(draft, ctx)
  return { mode: 'prompted' }
}
