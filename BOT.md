# 输入记录机器人

把「看到 / 听到 / 收藏了什么」变成频道里一条格式规范的帖子，并在发之前问一句心得。
代码在 `src/lib/bot/` 和 `src/pages/bot/`，跟站点一起部署在 Vercel 上；没有数据库。
帖子格式遵循 Muhang.github.io 仓库的 `tools/writer/POSTING.md`，周报草稿按同一套 tag 归栏。

## 日常怎么用

| 来源 | 你做什么 | 之后发生什么 |
|---|---|---|
| 任何链接（YouTube、文章、论文、播客、B 站…），或者一个 DOI | 分享 → Telegram → 机器人 | 机器人抓标题、猜类型，回一条「待发」消息；你回复它写心得，帖子就发到频道。论文的标题按 DOI 查 Crossref / DataCite，不开出版社网页 |
| 一句想法 | 直接把文字发给机器人 | 回一条「待发」消息，点「发布」，或改成生活帖 |
| GitHub star | 照常 star | 每天一次自动发成 `owner/repo #tool #github`，并在私聊里留一张「已发布」卡片 |
| Spotify 收藏 | 照常收藏 | 每天一次自动发成 `歌名 – 歌手 #music #spotify`，并在私聊里留一张「已发布」卡片 |
| Folo Personal | 收藏文章，在弹窗里写心得 | 心得连同全部摘录和批注直接发到频道；同一篇再投一次是改写原帖 |
| 其它应用 | 调 `/bot/ingest` | 有心得或摘录就直接发，都没有就在 Telegram 里问 |

私聊里有两种卡片：

- **📥 待发**：**回复它** = 写心得并发布。按钮可以不写心得直接发、换类型、丢弃。类型按钮上是全部类型的 tag，打勾的是当前类型。
- **✅ 已发布**：**回复它** = 改写那条帖子的心得，可以反复改。自动发的歌和 star 也是靠回复这张卡片补心得。

两种卡片的回复都可以：第一行写 `标题：xxx` 换标题；开头写 `#paper` 之类换类型。发链接时在后面跟一段话，这段话就是心得。

带图的生活帖仍然直接发到频道（机器人只处理文字和链接）。

## 第一次配置

1. **建机器人**：在 Telegram 里找 @BotFather，发 `/newbot`，拿到 token。
2. **让它能发帖**：把机器人加为频道管理员，只给「发布消息」权限。
3. **Vercel 环境变量**（Project → Settings → Environment Variables）：

   | 变量 | 值 |
   |---|---|
   | `BOT_TOKEN` | BotFather 给的 token |
   | `BOT_SECRET` | 自己生成的随机串，例如 `openssl rand -hex 24` |
   | `CRON_SECRET` | 和 `BOT_SECRET` 填一样的值（Vercel 的定时任务用它鉴权） |
   | `CHANNEL` | 已经有了：频道的用户名 |

4. **部署**这个分支，然后打开 `https://<站点域名>/bot/setup?key=<BOT_SECRET>`，它会把 Telegram 的 webhook 指过来并显示配置状态。
5. **认主**：给机器人发任意一条消息，它会回你的 Telegram ID。把它填进 `BOT_OWNER_ID`，重新部署。之后机器人只听这个 ID 的。

可选：

- **GitHub star**：`BOT_GITHUB_USER` 填 GitHub 用户名（读的是公开的 star 列表，不需要 token）。
- **Spotify 收藏**（需要 Premium）：
  1. 在 <https://developer.spotify.com/dashboard> 建一个应用，Redirect URI 填 `https://<站点域名>/bot/spotify`。
  2. 把 `SPOTIFY_CLIENT_ID`、`SPOTIFY_CLIENT_SECRET` 填进 Vercel，重新部署。
  3. 打开 `https://<站点域名>/bot/spotify?key=<BOT_SECRET>`，同意授权，把页面显示的那一整行（形如 `1764400000000.AQ…`）填进 `SPOTIFY_REFRESH_TOKEN`，重新部署。
  4. 前面那串数字是授权的时刻：只有这之后收藏的歌才会同步，以前的收藏不会被翻出来。最早那次授权拿到的是不带数字的 token，它以 2026-11-29 09:00 UTC 为界，效果相同。
  5. 这个 token 6 个月后过期，到时重做第 3 步。

`?key=` 会留在浏览器历史里；介意的话改用请求头：`curl -H "Authorization: Bearer <BOT_SECRET>" https://<站点域名>/bot/setup`。

## 接口

| 路径 | 用途 | 鉴权 |
|---|---|---|
| `POST /bot/telegram` | Telegram webhook | Telegram 带的 secret 请求头 |
| `POST /bot/ingest` | 其它来源投稿，JSON `{ url, title?, note?, type?, highlights?, publish?, messageId? }`，也认 Folo Actions 的 `{ entry, feed, view }` | `Authorization: Bearer <BOT_SECRET>` |
| `GET /bot/poll` | 轮询 GitHub star 与 Spotify 收藏；`vercel.json` 里的 cron 每天 03:00 UTC 触发 | Bearer 或 `?key=` |
| `GET /bot/setup` | 设置 webhook、查看配置状态 | Bearer 或 `?key=` |
| `GET /bot/spotify` | Spotify 一次性授权 | `?key=` |

投稿示例：

    curl -X POST https://<站点域名>/bot/ingest \
      -H "Authorization: Bearer <BOT_SECRET>" -H "Content-Type: application/json" \
      -d '{"url":"https://example.com/post","title":"文章标题","note":"我的心得"}'

`highlights` 是 `[{ text, note? }]`：每条在帖子里是一个引用块，后面跟它的批注；一条消息放不下时从后面截掉并注明。带 `messageId`（上次投稿返回的帖子号）是改写那条帖子，不会多出一条。返回 `{ ok, mode, link, messageId }`。

## 设计上的取舍

- **没有数据库**：卡片的状态就写在它自己的文字里（类型、标题、链接、帖子地址、心得），回复和按钮到达时再解析。
- **轮询以频道为准**：只看最近 48 小时的 star / 收藏，链接已出现在频道里的跳过；查不了频道时宁可不发。每个来源每次最多发 8 条。
- **轮询一天一次**：Vercel 免费版的 cron 上限。想更勤就让别的定时器去请求 `/bot/poll`。
- **YouTube 走分享而不是「点赞即记录」**：读点赞列表需要 Google OAuth，而且没有地方记「已经问过哪些」。

## 开发

    node --test src/lib/bot/

本地联调可以把 `BOT_API_BASE` 指向一个假的 Telegram 服务（默认 `https://api.telegram.org`）。
