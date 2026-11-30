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
// 按钮上直接显示 tag 本身（#video），与频道里看到的一致；顺序即按钮顺序。
export const TYPES = Object.keys(TYPE_LABELS)

const PENDING = '📥 待发'
const PUBLISHED = '✅ 已发布'
const NO_NOTE = '（还没写：回复这条消息写心得，或点下面的按钮）'
const NO_NOTE_PUBLISHED = '（没写：回复这条消息可以补上，再回复一次就是改写）'
const NO_TITLE = '（没抓到标题：回复时第一行写「标题：……」）'

// Telegram 一条消息最多 4096 个字符，留一点余量。
const POST_LIMIT = 3900
const HIGHLIGHT_LIMIT = 800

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
  if (doiOf(url))
    return { type: 'paper', platform: '' }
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

// 链接里的 DOI：doi.org/10.x/…，或出版社页面路径里的 /doi/10.x/…（Wiley、ACS、Science、PNAS、T&F 等）。
export function doiOf(url) {
  try {
    const u = new URL(url)
    const path = decodeURIComponent(u.pathname)
    const m = /(?:^(?:\/doi)?|\/doi(?:\/[a-z]+)?)\/(10\.\d{4,9}\/\S+)$/i.exec(path)
    if (!m || (!/(^|\.)doi\.org$/i.test(u.hostname) && !/\/doi\//i.test(path)))
      return ''
    return m[1].replace(/[.,;]+$/, '')
  }
  catch {
    return ''
  }
}

// 消息里不带链接、只有 DOI 文本（「10.1016/…」或「doi:10.1016/…」）。
export const BARE_DOI_RE = /(?:\bdoi:\s*)?\b(10\.\d{4,9}\/[^\s"<>]+[^\s"<>.,;)）】])/i

const stripMarkup = s => decodeEntities(String(s ?? '').replace(/<[^>]+>/g, ''))

// DOI 的标题直接问元数据库，不去开出版社的网页（Elsevier、ACS 等会拦机器人，
// doi.org 的多次跳转也常常超时）。Crossref 管绝大多数期刊，DataCite 管 arXiv、Zenodo。
async function doiTitle(doi, fetchImpl, opts) {
  const id = encodeURIComponent(doi)
  try {
    const res = await fetchImpl(`https://api.crossref.org/works/${id}`, opts)
    if (res.ok) {
      const { message } = await res.json()
      const title = cleanTitle(stripMarkup(message?.title?.[0]))
      const sub = cleanTitle(stripMarkup(message?.subtitle?.[0]))
      if (title)
        return sub ? `${title}: ${sub}` : title
    }
  }
  catch {}
  try {
    const res = await fetchImpl(`https://api.datacite.org/dois/${id}`, opts)
    if (res.ok)
      return cleanTitle(stripMarkup((await res.json()).data?.attributes?.titles?.[0]?.title))
  }
  catch {}
  return ''
}

// 抓标题：DOI 走 Crossref / DataCite，YouTube / Spotify 走 oEmbed（都不用密钥），
// 其余读网页的 og:title / <title>。抓不到返回空串，由用户在回复里补。
export async function fetchTitle(url, fetchImpl = fetch) {
  const opts = { headers: { 'user-agent': 'Mozilla/5.0 (compatible; BroadcastChannelBot/1.0)', 'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8' }, redirect: 'follow', signal: AbortSignal.timeout(5000) }
  try {
    const doi = doiOf(url)
    if (doi) {
      const title = await doiTitle(doi, fetchImpl, opts)
      if (title)
        return title
    }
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

// ---------- 卡片：机器人私聊里的「待发」「已发布」消息 ----------
//
// 两种卡片同一个格式，全部状态都在文字里：
//   📥 待发 #video #youtube        ✅ 已发布 #video #youtube
//   标题：……                       标题：……
//   链接：……                       链接：……
//   心得：……                       帖子：https://t.me/<频道>/<帖子号>
//                                  心得：……
// 回复「待发」卡片 = 写心得并发布；回复「已发布」卡片 = 改写那条帖子的心得。

export function formatCard({ status = 'pending', type, platform, title, url, note, link }) {
  const published = status === 'published'
  const lines = [`${published ? PUBLISHED : PENDING} #${type}${platform ? ` #${platform}` : ''}`, `标题：${title || NO_TITLE}`]
  if (url)
    lines.push(`链接：${url}`)
  if (published)
    lines.push(`帖子：${link}`)
  lines.push(`心得：${note || (published ? NO_NOTE_PUBLISHED : NO_NOTE)}`)
  return lines.join('\n')
}

export function parseCard(text) {
  const lines = String(text ?? '').split('\n')
  const status = lines[0]?.startsWith(PENDING) ? 'pending' : lines[0]?.startsWith(PUBLISHED) ? 'published' : ''
  if (!status)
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
  const link = field('帖子')
  const messageId = Number(/\/(\d+)$/.exec(link)?.[1] ?? 0)
  if (status === 'published' && !messageId)
    return null
  return {
    status,
    type,
    platform: tags.find(t => t !== type) || '',
    title: title === NO_TITLE ? '' : title,
    url: field('链接'),
    note: note === NO_NOTE || note === NO_NOTE_PUBLISHED ? '' : note,
    ...(status === 'published' ? { link, messageId } : {}),
  }
}

// 全部类型都列出来，当前的那个打勾：不会因为「当前类型不在按钮里」而选错。
function keyboard(draft) {
  const buttons = TYPES.map(t => ({ text: t === draft.type ? `✓ #${t}` : `#${t}`, callback_data: `t:${t}` }))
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

const escapeHtml = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

// 标注：[{ text, note }]。原文里的 # 换成全角，免得被 Telegram 当成 tag。
export function cleanHighlights(list) {
  if (!Array.isArray(list))
    return []
  return list
    .map(h => ({
      text: String(h?.text ?? '').replace(/\s+/g, ' ').replace(/#/g, '＃').trim(),
      note: String(h?.note ?? '').trim(),
    }))
    .filter(h => h.text)
    .map(h => ({ ...h, text: h.text.length > HIGHLIGHT_LIMIT ? `${h.text.slice(0, HIGHLIGHT_LIMIT)}…` : h.text }))
}

// 频道帖子的最终内容（Telegram HTML）：标题 + tag / 心得 / 标注（引用块 + 批注）/ 链接。
// 就是 POSTING.md 的格式；标注太多放不下时，从后面截掉并注明。
export function composePost({ type, platform, title, note, url, highlights }) {
  let fallback = '无题'
  try {
    fallback = url ? new URL(url).hostname.replace(/^www\./, '') : fallback
  }
  catch {}
  const head = `${cleanTitle(title) || fallback} #${type}${platform ? ` #${platform}` : ''}`
  const body = String(note ?? '').trim()
  const all = cleanHighlights(highlights)

  let used = head.length + body.length + String(url ?? '').length + 3
  const quotes = []
  let shown = 0
  for (const h of all) {
    const cost = h.text.length + h.note.length + 2
    if (used + cost > POST_LIMIT)
      break
    used += cost
    shown += 1
    quotes.push(`<blockquote>${escapeHtml(h.text)}</blockquote>`)
    if (h.note)
      quotes.push(escapeHtml(h.note))
  }
  if (shown < all.length)
    quotes.push(`（另有 ${all.length - shown} 条标注没有放进来）`)
  return [escapeHtml(head), escapeHtml(body), ...quotes, escapeHtml(url)].filter(Boolean).join('\n')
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
  '• 发出去之后，再回复「已发布」那条消息 = 改写帖子里的心得',
  '• 回复的第一行写「标题：xxx」可以换标题，开头写 #paper 之类可以换类型',
  '• 按钮上是全部类型的 tag，打勾的是当前类型',
  '• 链接后面直接跟一段话，这段话就是心得',
  '• 只发一个 DOI（10.xxxx/… 或 doi:10.xxxx/…）也行，当论文处理',
  '• 只发文字（没有链接）= 一条想法或生活帖',
].join('\n')

// 发到频道，返回帖子的链接与帖子号。
export async function publish(draft, { config, tg }) {
  const sent = await tg('sendMessage', { chat_id: `@${config.channel}`, text: composePost(draft), parse_mode: 'HTML' })
  return { link: `https://t.me/${config.channel}/${sent.message_id}`, messageId: sent.message_id }
}

// 改写一条已经发出去的帖子。内容没变时 Telegram 会报错，当作成功。
export async function republish(draft, messageId, { config, tg }) {
  try {
    await tg('editMessageText', { chat_id: `@${config.channel}`, message_id: messageId, text: composePost(draft), parse_mode: 'HTML' })
  }
  catch (err) {
    if (!/not modified/i.test(String(err.message)))
      throw err
  }
  return { link: `https://t.me/${config.channel}/${messageId}`, messageId }
}

const noPreview = { link_preview_options: { is_disabled: true } }

// 把一条草稿交给主人确认：私聊里发一条带按钮的「待发」卡片。
export async function sendPrompt(draft, { config, tg }) {
  return tg('sendMessage', { chat_id: config.ownerId, text: formatCard(draft), reply_markup: keyboard(draft), ...noPreview })
}

// 自动发出去的帖子（歌、star）也在私聊里留一张「已发布」卡片：回复它就能补心得。
export async function notifyPublished(draft, link, { config, tg }) {
  if (!config.ownerId)
    return
  return tg('sendMessage', { chat_id: config.ownerId, text: formatCard({ ...draft, status: 'published', link }), ...noPreview })
}

// 把私聊里的卡片改成「已发布」。
function showPublished(draft, link, cardMsg, { tg }) {
  return tg('editMessageText', {
    chat_id: cardMsg.chat.id,
    message_id: cardMsg.message_id,
    text: formatCard({ ...draft, status: 'published', link }),
    ...noPreview,
  })
}

async function finish(draft, cardMsg, ctx) {
  const { link } = await publish(draft, ctx)
  await showPublished(draft, link, cardMsg, ctx)
}

async function revise(draft, cardMsg, ctx) {
  const { link } = await republish(draft, draft.messageId, ctx)
  await showPublished(draft, link, cardMsg, ctx)
}

async function onCallback(query, ctx) {
  const { config, tg } = ctx
  const msg = query.message
  const draft = parseCard(msg?.text)
  const answer = text => tg('answerCallbackQuery', { callback_query_id: query.id, text })
  if (String(query.from?.id) !== config.ownerId || draft?.status !== 'pending')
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
    if (type === draft.type)
      return answer(`已经是 #${type}`)
    const guessed = draft.url ? guessType(draft.url) : { type: '', platform: '' }
    const next = { ...draft, type, platform: guessed.type === type ? guessed.platform : '' }
    await tg('editMessageText', {
      chat_id: msg.chat.id,
      message_id: msg.message_id,
      text: formatCard(next),
      reply_markup: keyboard(next),
      ...noPreview,
    })
    return answer(`类型改为 #${type}`)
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

  // 回复「待发」卡片 = 写心得并发布；回复「已发布」卡片 = 改写那条帖子的心得。
  const card = parseCard(msg.reply_to_message?.text)
  if (card && msg.reply_to_message.from?.is_bot) {
    if (!text)
      return say('心得要用文字回复。')
    const next = applyReply(card, text)
    return card.status === 'published' ? revise(next, msg.reply_to_message, ctx) : finish(next, msg.reply_to_message, ctx)
  }

  const link = firstUrl(msg)
  const bareDoi = link ? null : BARE_DOI_RE.exec(text)
  const url = link || (bareDoi ? `https://doi.org/${bareDoi[1]}` : '')
  if (url) {
    const clean = cleanUrl(url)
    const note = text.replace(bareDoi ? bareDoi[0] : url, '').trim()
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

// body: { url, title?, note?, type?, highlights?: [{ text, note? }], publish?, messageId? }
// 也接受 Folo Actions 的 webhook 形状 { entry: { title, url }, feed, view }。
//   - 带 messageId：改写那条已经发出去的帖子（再次投稿 = 更新，不会多出一条）
//   - 有心得或标注，或 publish: true：直接发频道
//   - 都没有：在私聊里问心得
export async function ingest(body, ctx) {
  const entry = body?.entry && typeof body.entry === 'object' ? body.entry : body ?? {}
  const rawUrl = String(entry.url ?? '').trim()
  const note = String(body?.note ?? '').trim()
  const highlights = cleanHighlights(body?.highlights)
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
    highlights,
  }
  const messageId = Number.isInteger(body?.messageId) && body.messageId > 0 ? body.messageId : 0
  if (messageId)
    return { mode: 'updated', ...await republish(draft, messageId, ctx) }
  if (note || highlights.length || body?.publish === true)
    return { mode: 'published', ...await publish(draft, ctx) }
  await sendPrompt(draft, ctx)
  return { mode: 'prompted' }
}
