// 运行：node --test src/lib/bot/
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  applyReply,
  cleanTitle,
  cleanUrl,
  composePost,
  doiOf,
  fetchTitle,
  formatCard,
  guessType,
  handleUpdate,
  ingest,
  parseCard,
  sameSecret,
} from './core.js'
import { parseSpotifyToken, pollGithub, pollSpotify, SPOTIFY_SYNC_START } from './sources.js'

const config = { token: 't', secret: 's', ownerId: '42', channel: 'mychan' }

// 记录机器人发出的每个 Telegram 调用。
function fakeTg() {
  const calls = []
  const tg = async (method, params) => {
    calls.push({ method, ...params })
    return { message_id: 900 + calls.length }
  }
  return { calls, tg }
}
function ctx(extra = {}) {
  const { calls, tg } = fakeTg()
  return { calls, config, tg, fetchTitle: async () => '抓到的标题', ...extra }
}
const fromOwner = { id: 42 }
const chat = { id: 42, type: 'private' }

test('guessType maps hosts to the posting types', () => {
  assert.deepEqual(guessType('https://www.youtube.com/watch?v=1'), { type: 'video', platform: 'youtube' })
  assert.deepEqual(guessType('https://youtu.be/1'), { type: 'video', platform: 'youtube' })
  assert.deepEqual(guessType('https://github.com/a/b'), { type: 'tool', platform: 'github' })
  assert.deepEqual(guessType('https://open.spotify.com/track/1'), { type: 'music', platform: 'spotify' })
  assert.deepEqual(guessType('https://open.spotify.com/episode/1'), { type: 'podcast', platform: 'spotify' })
  assert.deepEqual(guessType('https://doi.org/10.1/x'), { type: 'paper', platform: '' })
  assert.deepEqual(guessType('https://www.nature.com/articles/x'), { type: 'paper', platform: '' })
  assert.deepEqual(guessType('https://example.com/post'), { type: 'article', platform: '' })
})

test('cleanTitle / cleanUrl', () => {
  assert.equal(cleanTitle('对话  张朝阳 #创业 #成功'), '对话 张朝阳')
  assert.equal(cleanTitle('C# 入门 - YouTube'), 'C＃ 入门')
  assert.equal(cleanUrl('https://www.youtube.com/watch?v=abc&si=xyz&utm_source=x'), 'https://www.youtube.com/watch?v=abc')
})

test('doiOf finds the DOI in doi.org and publisher links', () => {
  assert.equal(doiOf('https://doi.org/10.1016/j.cell.2020.01.001'), '10.1016/j.cell.2020.01.001')
  assert.equal(doiOf('https://dx.doi.org/10.1364/OE.27.000001'), '10.1364/OE.27.000001')
  assert.equal(doiOf('https://pubs.acs.org/doi/10.1021/acs.nanolett.0c01234'), '10.1021/acs.nanolett.0c01234')
  assert.equal(doiOf('https://onlinelibrary.wiley.com/doi/full/10.1002/adma.201906754'), '10.1002/adma.201906754')
  assert.equal(doiOf('https://www.nature.com/articles/s41586-020-2649-2'), '')
  assert.equal(doiOf('https://example.com/10.1000/x'), '')
  assert.deepEqual(guessType('https://www.tandfonline.com/doi/full/10.1080/1234'), { type: 'paper', platform: '' })
})

function fakeFetch(routes) {
  const seen = []
  const impl = async (url) => {
    seen.push(url)
    const hit = Object.entries(routes).find(([k]) => url.startsWith(k))
    if (!hit)
      return { ok: false, status: 404, headers: new Headers(), json: async () => ({}), text: async () => '' }
    return { ok: true, status: 200, headers: new Headers({ 'content-type': 'application/json' }), json: async () => hit[1], text: async () => '' }
  }
  return { impl, seen }
}

test('fetchTitle asks Crossref for DOIs instead of the publisher page', async () => {
  const { impl, seen } = fakeFetch({ 'https://api.crossref.org/works/10.1016%2Fj.cell.2020.01.001': { message: { title: ['All-Optical <i>in vivo</i> Imaging &amp; More'], subtitle: [] } } })
  assert.equal(await fetchTitle('https://doi.org/10.1016/j.cell.2020.01.001', impl), 'All-Optical in vivo Imaging & More')
  assert.deepEqual(seen, ['https://api.crossref.org/works/10.1016%2Fj.cell.2020.01.001'])
})

test('fetchTitle falls back to DataCite for arXiv / Zenodo DOIs', async () => {
  const { impl } = fakeFetch({ 'https://api.datacite.org/dois/': { data: { attributes: { titles: [{ title: 'Attention Is All You Need' }] } } } })
  assert.equal(await fetchTitle('https://doi.org/10.48550/arXiv.1706.03762', impl), 'Attention Is All You Need')
})

test('a bare DOI in the message becomes a doi.org paper link', async () => {
  const c = ctx()
  await handleUpdate({ message: { message_id: 1, from: fromOwner, chat, text: 'doi:10.1016/j.cell.2020.01.001 很漂亮的成像' } }, c)
  assert.equal(c.calls[0].text, '📥 待发 #paper\n标题：抓到的标题\n链接：https://doi.org/10.1016/j.cell.2020.01.001\n心得：很漂亮的成像')
})

test('cards round-trip, including multi-line notes', () => {
  const draft = { type: 'video', platform: 'youtube', title: '什么是三观', url: 'https://youtu.be/1', note: '第一段\n第二段' }
  assert.deepEqual(parseCard(formatCard(draft)), { status: 'pending', ...draft })
  const empty = { type: 'article', platform: '', title: '', url: 'https://e.com/a', note: '' }
  assert.deepEqual(parseCard(formatCard(empty)), { status: 'pending', ...empty })
  const done = { ...draft, status: 'published', link: 'https://t.me/mychan/77' }
  assert.equal(formatCard(done), '✅ 已发布 #video #youtube\n标题：什么是三观\n链接：https://youtu.be/1\n帖子：https://t.me/mychan/77\n心得：第一段\n第二段')
  assert.deepEqual(parseCard(formatCard(done)), { ...done, messageId: 77 })
  assert.equal(parseCard(formatCard({ ...done, note: '' })).note, '')
  assert.equal(parseCard('普通消息'), null)
})

test('composePost follows the posting format, as Telegram HTML', () => {
  assert.equal(
    composePost({ type: 'video', platform: 'youtube', title: '什么是三观', note: '四重世界。', url: 'https://youtu.be/1' }),
    '什么是三观 #video #youtube\n四重世界。\nhttps://youtu.be/1',
  )
  assert.equal(composePost({ type: 'thought', platform: '', title: '做对的事 > 把事做对', note: '', url: '' }), '做对的事 &gt; 把事做对 #thought')
  assert.equal(composePost({ type: 'article', platform: '', title: '', note: '', url: 'https://www.e.com/a?x=1&y=2' }), 'e.com #article\nhttps://www.e.com/a?x=1&amp;y=2')
})

test('composePost puts every highlight in as a quote, with its annotation', () => {
  const post = composePost({
    type: 'article',
    platform: '',
    title: 'T',
    note: '整篇的心得',
    url: 'https://e.com/a',
    highlights: [{ text: '第一段  原文 <b> #tag', note: '对它的批注' }, { text: '第二段原文', note: '' }, { text: ' ' }],
  })
  assert.equal(post, 'T #article\n整篇的心得\n<blockquote>第一段 原文 &lt;b&gt; ＃tag</blockquote>\n对它的批注\n<blockquote>第二段原文</blockquote>\nhttps://e.com/a')

  const many = Array.from({ length: 12 }, (_, i) => ({ text: `${i}`.repeat(700), note: '' }))
  const long = composePost({ type: 'article', platform: '', title: 'T', note: '', url: 'https://e.com/a', highlights: many })
  assert.ok(long.length < 4096)
  assert.match(long, /（另有 7 条标注没有放进来）\nhttps:\/\/e\.com\/a$/)
})

test('applyReply: note, optional title and type overrides', () => {
  const draft = { type: 'article', platform: '', title: '原标题', url: 'https://www.nature.com/x', note: '' }
  assert.deepEqual(applyReply(draft, '学到了很多'), { ...draft, note: '学到了很多' })
  assert.deepEqual(applyReply(draft, '#paper 标题：新标题\n一句话贡献'), { ...draft, type: 'paper', title: '新标题', note: '一句话贡献' })
  const video = { type: 'video', platform: 'youtube', title: 'T', url: 'https://youtu.be/1', note: '' }
  assert.equal(applyReply(video, '#film 好看').platform, '')
})

test('a link becomes a prompt; replying publishes to the channel', async () => {
  const c = ctx()
  await handleUpdate({ message: { message_id: 1, from: fromOwner, chat, text: 'https://youtu.be/1?si=abc', entities: [{ type: 'url', offset: 0, length: 25 }] } }, c)
  assert.equal(c.calls.length, 1)
  const prompt = c.calls[0]
  assert.equal(prompt.chat_id, '42')
  assert.equal(prompt.text, '📥 待发 #video #youtube\n标题：抓到的标题\n链接：https://youtu.be/1\n心得：（还没写：回复这条消息写心得，或点下面的按钮）')
  assert.equal(prompt.reply_markup.inline_keyboard[0][0].callback_data, 'pub')

  const c2 = ctx()
  await handleUpdate({ message: { message_id: 2, from: fromOwner, chat, text: '讲得很清楚', reply_to_message: { message_id: 901, chat, from: { is_bot: true }, text: prompt.text } } }, c2)
  assert.deepEqual(c2.calls[0], { method: 'sendMessage', chat_id: '@mychan', text: '抓到的标题 #video #youtube\n讲得很清楚\nhttps://youtu.be/1', parse_mode: 'HTML' })
  assert.equal(c2.calls[1].method, 'editMessageText')
  assert.equal(c2.calls[1].text, '✅ 已发布 #video #youtube\n标题：抓到的标题\n链接：https://youtu.be/1\n帖子：https://t.me/mychan/901\n心得：讲得很清楚')
  assert.equal(c2.calls[1].reply_markup, undefined)

  // 再回复「已发布」卡片 = 改写频道里那条帖子的心得
  const c3 = ctx()
  await handleUpdate({ message: { message_id: 3, from: fromOwner, chat, text: '重看一遍，更清楚了', reply_to_message: { message_id: 901, chat, from: { is_bot: true }, text: c2.calls[1].text } } }, c3)
  assert.deepEqual(c3.calls[0], { method: 'editMessageText', chat_id: '@mychan', message_id: 901, text: '抓到的标题 #video #youtube\n重看一遍，更清楚了\nhttps://youtu.be/1', parse_mode: 'HTML' })
  assert.match(c3.calls[1].text, /帖子：https:\/\/t\.me\/mychan\/901\n心得：重看一遍，更清楚了$/)
})

test('the keyboard lists every type as its tag, with the current one ticked', async () => {
  const c = ctx()
  await handleUpdate({ message: { message_id: 1, from: fromOwner, chat, text: 'https://youtu.be/1' } }, c)
  const rows = c.calls[0].reply_markup.inline_keyboard
  assert.deepEqual(rows.slice(1, -1).flat().map(b => b.text), ['#article', '#paper', '✓ #video', '#podcast', '#book', '#film', '#tool', '#music', '#thought', '#life'])
  assert.equal(rows.at(-1)[0].callback_data, 'drop')
})

test('buttons: change type, publish without a note, discard', async () => {
  const text = formatCard({ type: 'article', platform: '', title: 'T', url: 'https://e.com/a', note: '' })
  const query = data => ({ callback_query: { id: 'q', from: fromOwner, data, message: { message_id: 7, chat, text } } })

  const a = ctx()
  await handleUpdate(query('t:paper'), a)
  assert.equal(a.calls[0].method, 'editMessageText')
  assert.match(a.calls[0].text, /^📥 待发 #paper\n/)
  assert.ok(a.calls[0].reply_markup.inline_keyboard.flat().some(b => b.text === '✓ #paper'))

  const b = ctx()
  await handleUpdate(query('pub'), b)
  assert.equal(b.calls[0].text, 'T #article\nhttps://e.com/a')
  assert.match(b.calls[1].text, /^✅ 已发布 #article\n标题：T\n链接：https:\/\/e\.com\/a\n帖子：https:\/\/t\.me\/mychan\/901\n心得：（没写/)

  const d = ctx()
  await handleUpdate(query('drop'), d)
  assert.deepEqual(d.calls.map(x => x.method), ['deleteMessage', 'answerCallbackQuery'])
})

test('plain text becomes a thought; strangers are ignored; unset owner only learns their id', async () => {
  const a = ctx()
  await handleUpdate({ message: { message_id: 1, from: fromOwner, chat, text: '做对的事 > 把事做对\n容易排错的是第二第三项。' } }, a)
  assert.equal(a.calls[0].text, '📥 待发 #thought\n标题：做对的事 > 把事做对\n心得：容易排错的是第二第三项。')

  const b = ctx()
  await handleUpdate({ message: { message_id: 1, from: { id: 7 }, chat: { id: 7, type: 'private' }, text: 'https://e.com' } }, b)
  await handleUpdate({ callback_query: { id: 'q', from: { id: 7 }, data: 'pub', message: { message_id: 7, chat, text: formatCard({ type: 'article', platform: '', title: 'T', url: 'https://e.com/a', note: '' }) } } }, b)
  assert.deepEqual(b.calls.map(x => x.method), ['answerCallbackQuery'])

  const c = ctx({ config: { ...config, ownerId: '' } })
  await handleUpdate({ message: { message_id: 1, from: { id: 7 }, chat: { id: 7, type: 'private' }, text: 'hi' } }, c)
  assert.match(c.calls[0].text, /你的 Telegram ID 是 7/)
  assert.equal(c.calls.length, 1)
})

test('ingest: with a note it publishes, without it asks; accepts the Folo webhook shape', async () => {
  const a = ctx()
  assert.deepEqual(await ingest({ url: 'https://e.com/a?utm_source=x', title: '一篇文章', note: '写得好' }, a), { mode: 'published', link: 'https://t.me/mychan/901', messageId: 901 })
  assert.equal(a.calls[0].text, '一篇文章 #article\n写得好\nhttps://e.com/a')

  const b = ctx()
  assert.deepEqual(await ingest({ entry: { title: 'Folo 里的文章', url: 'https://e.com/b' }, feed: { title: 'F' }, view: 0 }, b), { mode: 'prompted' })
  assert.match(b.calls[0].text, /^📥 待发 #article\n标题：Folo 里的文章\n链接：https:\/\/e\.com\/b\n/)

  // 只有标注、没有心得：也直接发；带 messageId 再投一次 = 改写原帖
  const c = ctx()
  const body = { url: 'https://e.com/c', title: '带标注的文章', highlights: [{ text: '原文', note: '批注' }] }
  assert.equal((await ingest(body, c)).mode, 'published')
  assert.equal(c.calls[0].text, '带标注的文章 #article\n<blockquote>原文</blockquote>\n批注\nhttps://e.com/c')
  const d = ctx()
  assert.deepEqual(await ingest({ ...body, note: '补的心得', messageId: 55 }, d), { mode: 'updated', link: 'https://t.me/mychan/55', messageId: 55 })
  assert.deepEqual([d.calls[0].method, d.calls[0].message_id], ['editMessageText', 55])

  await assert.rejects(ingest({ url: 'javascript:alert(1)' }, ctx()), /http/)
  await assert.rejects(ingest({}, ctx()), /需要 url/)
})

test('sameSecret', () => {
  assert.equal(sameSecret('abc', 'abc'), true)
  assert.equal(sameSecret('abc', 'abd'), false)
  assert.equal(sameSecret('', ''), false)
  assert.equal(sameSecret(null, 'abc'), false)
})

// ---------- 轮询 ----------

const now = Date.parse('2026-12-01T12:00:00Z')
const res = (body, ok = true) => ({ ok, status: ok ? 200 : 500, json: async () => body, text: async () => body })

test('pollGithub posts fresh stars once, oldest first', async () => {
  const stars = [
    { starred_at: '2026-12-01T10:00:00Z', repo: { full_name: 'a/new', description: 'New #tool', html_url: 'https://github.com/a/new' } },
    { starred_at: '2026-12-01T08:00:00Z', repo: { full_name: 'a/Posted', description: null, html_url: 'https://github.com/a/Posted' } },
    { starred_at: '2026-11-30T20:00:00Z', repo: { full_name: 'a/older', description: 'Older', html_url: 'https://github.com/a/older' } },
    { starred_at: '2026-11-20T00:00:00Z', repo: { full_name: 'a/ancient', description: '', html_url: 'https://github.com/a/ancient' } },
  ]
  const fetchImpl = async url => url.startsWith('https://api.github.com/') ? res(stars) : res('<a href="https://github.com/a/posted">x</a>')
  const { calls, tg } = fakeTg()
  const out = await pollGithub({ ...config, githubUser: 'me' }, { tg, fetchImpl, now })
  assert.deepEqual(out, { source: 'github', posted: ['a/older', 'a/new'] })
  // 每条帖子后面跟一张私聊里的「已发布」卡片
  assert.deepEqual(calls.map(c => c.chat_id), ['@mychan', '42', '@mychan', '42'])
  assert.equal(calls[0].text, 'a/older #tool #github\nOlder\nhttps://github.com/a/older')
  assert.equal(calls[1].text, '✅ 已发布 #tool #github\n标题：a/older\n链接：https://github.com/a/older\n帖子：https://t.me/mychan/901\n心得：Older')
  assert.equal(calls[2].text, 'a/new #tool #github\nNew\nhttps://github.com/a/new')
})

test('pollGithub refuses to post when the channel cannot be checked', async () => {
  const stars = [{ starred_at: '2026-12-01T10:00:00Z', repo: { full_name: 'a/new', description: '', html_url: 'https://github.com/a/new' } }]
  const fetchImpl = async url => url.startsWith('https://api.github.com/') ? res(stars) : res('', false)
  const { calls, tg } = fakeTg()
  await assert.rejects(pollGithub({ ...config, githubUser: 'me' }, { tg, fetchImpl, now }), /频道预览页/)
  assert.equal(calls.length, 0)
})

test('pollSpotify posts newly liked tracks that are not in the channel yet', async () => {
  const items = [
    { added_at: '2026-12-01T11:00:00Z', track: { id: 'T2', name: 'Yellow', artists: [{ name: 'Coldplay' }], external_urls: { spotify: 'https://open.spotify.com/track/T2' } } },
    { added_at: '2026-12-01T09:00:00Z', track: { id: 'T1', name: 'Old', artists: [{ name: 'A' }, { name: 'B' }], external_urls: { spotify: 'https://open.spotify.com/track/T1' } } },
  ]
  const fetchImpl = async (url) => {
    if (url.includes('accounts.spotify.com'))
      return res({ access_token: 'tok' })
    if (url.includes('api.spotify.com'))
      return res({ items })
    return res('… open.spotify.com/track/t1 …')
  }
  const { calls, tg } = fakeTg()
  const cfg = { ...config, spotifyClientId: 'id', spotifyClientSecret: 'sec', spotifyRefreshToken: 'rt' }
  assert.deepEqual(await pollSpotify(cfg, { tg, fetchImpl, now }), { source: 'spotify', posted: ['Yellow – Coldplay'] })
  assert.equal(calls[0].text, 'Yellow – Coldplay #music #spotify\nhttps://open.spotify.com/track/T2')
  assert.equal(calls[1].chat_id, '42')
  assert.match(calls[1].text, /^✅ 已发布 #music #spotify\n标题：Yellow – Coldplay\n/)

  // 回复那张卡片 = 给这首歌的帖子补心得
  const c = ctx()
  await handleUpdate({ message: { message_id: 9, from: fromOwner, chat, text: '循环了一下午', reply_to_message: { message_id: 902, chat, from: { is_bot: true }, text: calls[1].text } } }, c)
  assert.deepEqual(c.calls[0], { method: 'editMessageText', chat_id: '@mychan', message_id: 901, text: 'Yellow – Coldplay #music #spotify\n循环了一下午\nhttps://open.spotify.com/track/T2', parse_mode: 'HTML' })

  // 授权之前收藏的歌不发：token 前面带着授权时刻
  const later = fakeTg()
  const since = Date.parse('2026-12-01T11:30:00Z')
  assert.deepEqual(await pollSpotify({ ...cfg, spotifyRefreshToken: `${since}.rt` }, { tg: later.tg, fetchImpl: async url => url.includes('t.me') ? res('') : fetchImpl(url), now }), { source: 'spotify', posted: [] })
  assert.equal(later.calls.length, 0)
  assert.deepEqual(parseSpotifyToken(`${since}.rt`), { since, token: 'rt' })
  // 不带时间的旧 token：以同步上线的时刻为界，更早的收藏同样不发
  assert.deepEqual(parseSpotifyToken('rt'), { since: SPOTIFY_SYNC_START, token: 'rt' })
  const old = fakeTg()
  const before = SPOTIFY_SYNC_START - 60_000
  const oldItems = [{ added_at: new Date(before).toISOString(), track: { id: 'T0', name: 'Before', artists: [{ name: 'A' }], external_urls: { spotify: 'https://open.spotify.com/track/T0' } } }]
  const oldFetch = async url => url.includes('accounts.spotify.com') ? res({ access_token: 'tok' }) : url.includes('api.spotify.com') ? res({ items: oldItems }) : res('')
  assert.deepEqual(await pollSpotify(cfg, { tg: old.tg, fetchImpl: oldFetch, now: SPOTIFY_SYNC_START + 3_600_000 }), { source: 'spotify', posted: [] })
  assert.deepEqual(await pollSpotify(config, { tg, fetchImpl, now }), { source: 'spotify', skipped: '没有配置 SPOTIFY_CLIENT_ID / SPOTIFY_CLIENT_SECRET / SPOTIFY_REFRESH_TOKEN' })
})
