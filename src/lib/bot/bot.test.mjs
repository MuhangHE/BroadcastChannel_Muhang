// 运行：node --test src/lib/bot/
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  applyReply,
  cleanTitle,
  cleanUrl,
  composePost,
  formatPrompt,
  guessType,
  handleUpdate,
  ingest,
  parsePrompt,
  sameSecret,
} from './core.js'
import { pollGithub, pollSpotify } from './sources.js'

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

test('prompt text round-trips, including multi-line notes', () => {
  const draft = { type: 'video', platform: 'youtube', title: '什么是三观', url: 'https://youtu.be/1', note: '第一段\n第二段' }
  assert.deepEqual(parsePrompt(formatPrompt(draft)), draft)
  const empty = { type: 'article', platform: '', title: '', url: 'https://e.com/a', note: '' }
  assert.deepEqual(parsePrompt(formatPrompt(empty)), empty)
  assert.equal(parsePrompt('普通消息'), null)
})

test('composePost follows the posting format', () => {
  assert.equal(
    composePost({ type: 'video', platform: 'youtube', title: '什么是三观', note: '四重世界。', url: 'https://youtu.be/1' }),
    '什么是三观 #video #youtube\n四重世界。\nhttps://youtu.be/1',
  )
  assert.equal(composePost({ type: 'thought', platform: '', title: '做对的事 > 把事做对', note: '', url: '' }), '做对的事 > 把事做对 #thought')
  assert.equal(composePost({ type: 'article', platform: '', title: '', note: '', url: 'https://www.e.com/a' }), 'e.com #article\nhttps://www.e.com/a')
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
  assert.deepEqual(c2.calls[0], { method: 'sendMessage', chat_id: '@mychan', text: '抓到的标题 #video #youtube\n讲得很清楚\nhttps://youtu.be/1' })
  assert.equal(c2.calls[1].method, 'editMessageText')
  assert.match(c2.calls[1].text, /^✅ 已发布 #video\n抓到的标题\nhttps:\/\/t\.me\/mychan\/901$/)
  assert.equal(c2.calls[1].reply_markup, undefined)
})

test('buttons: change type, publish without a note, discard', async () => {
  const text = formatPrompt({ type: 'article', platform: '', title: 'T', url: 'https://e.com/a', note: '' })
  const query = data => ({ callback_query: { id: 'q', from: fromOwner, data, message: { message_id: 7, chat, text } } })

  const a = ctx()
  await handleUpdate(query('t:paper'), a)
  assert.equal(a.calls[0].method, 'editMessageText')
  assert.match(a.calls[0].text, /^📥 待发 #paper\n/)

  const b = ctx()
  await handleUpdate(query('pub'), b)
  assert.equal(b.calls[0].text, 'T #article\nhttps://e.com/a')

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
  await handleUpdate({ callback_query: { id: 'q', from: { id: 7 }, data: 'pub', message: { message_id: 7, chat, text: formatPrompt({ type: 'article', platform: '', title: 'T', url: 'https://e.com/a', note: '' }) } } }, b)
  assert.deepEqual(b.calls.map(x => x.method), ['answerCallbackQuery'])

  const c = ctx({ config: { ...config, ownerId: '' } })
  await handleUpdate({ message: { message_id: 1, from: { id: 7 }, chat: { id: 7, type: 'private' }, text: 'hi' } }, c)
  assert.match(c.calls[0].text, /你的 Telegram ID 是 7/)
  assert.equal(c.calls.length, 1)
})

test('ingest: with a note it publishes, without it asks; accepts the Folo webhook shape', async () => {
  const a = ctx()
  assert.deepEqual(await ingest({ url: 'https://e.com/a?utm_source=x', title: '一篇文章', note: '写得好' }, a), { mode: 'published', link: 'https://t.me/mychan/901' })
  assert.equal(a.calls[0].text, '一篇文章 #article\n写得好\nhttps://e.com/a')

  const b = ctx()
  assert.deepEqual(await ingest({ entry: { title: 'Folo 里的文章', url: 'https://e.com/b' }, feed: { title: 'F' }, view: 0 }, b), { mode: 'prompted' })
  assert.match(b.calls[0].text, /^📥 待发 #article\n标题：Folo 里的文章\n链接：https:\/\/e\.com\/b\n/)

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
  assert.equal(calls[0].text, 'a/older #tool #github\nOlder\nhttps://github.com/a/older')
  assert.equal(calls[1].text, 'a/new #tool #github\nNew\nhttps://github.com/a/new')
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
  assert.deepEqual(await pollSpotify(config, { tg, fetchImpl, now }), { source: 'spotify', skipped: '没有配置 SPOTIFY_CLIENT_ID / SPOTIFY_CLIENT_SECRET / SPOTIFY_REFRESH_TOKEN' })
})
