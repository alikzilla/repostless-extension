// Ответ TikTok → посты, посты → файлы. Формат поста такой же, как в src/repostless_extension/parse.py.
/** Больше с одной вкладки игра не берёт: партия — до 8 постов на человека. */
const GAME_POSTS = 40;

const toInt = (value) => Math.trunc(Number(value)) || 0;
const firstUrl = (image) => image?.imageURL?.urlList?.[0] ?? '';

function parsePost(item) {
  const id = String(item.id || '');
  if (!id) return null;
  const { author = {}, music = {}, video = {}, imagePost, stats = {}, statsV2 = {} } = item;
  const type = imagePost?.images?.length ? 'photo' : 'video';
  const images = (imagePost?.images ?? []).map(firstUrl).filter(Boolean);
  const username = author.uniqueId || '';
  const stat = (key) => toInt(stats[key] ?? statsV2[key]);
  return {
    id,
    type,
    url: `https://www.tiktok.com/@${username}/${type}/${id}`,
    author: { username, nickname: author.nickname || '', avatar: author.avatarThumb || '' },
    description: item.desc || '',
    created_at: toInt(item.createTime),
    duration: type === 'video' ? toInt(video.duration) : null,
    cover: type === 'photo' ? firstUrl(imagePost.cover) || images[0] || '' : video.cover || '',
    images,
    music: { title: music.title || '', url: music.playUrl || '' },
    stats: {
      likes: stat('diggCount'),
      comments: stat('commentCount'),
      saves: stat('collectCount'),
      shares: stat('shareCount'),
      plays: stat('playCount'),
    },
  };
}

/** Одна страница списка; null — TikTok ответил без данных. */
function parsePage(body) {
  let payload;
  try {
    payload = JSON.parse(body);
  } catch {
    return null;
  }
  if (!payload || typeof payload !== 'object' || payload.statusCode) return null;
  return { posts: (payload.itemList ?? []).map(parsePost).filter(Boolean), hasMore: Boolean(payload.hasMore) };
}

function csvCell(value) {
  let text = String(value ?? '');
  // Чужое описание не должно выполниться в Excel как формула.
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

function toCsv(posts) {
  const rows = [['Ссылка', 'Тип', 'Автор', 'Имя автора', 'Описание', 'Дата поста', 'Музыка', 'Просмотры', 'Лайки', 'Комментарии', 'Сохранения', 'Поделились']];
  for (const p of posts) {
    rows.push([
      p.url,
      p.type === 'photo' ? 'фото' : 'видео',
      p.author.username,
      p.author.nickname,
      p.description,
      p.created_at ? new Date(p.created_at * 1000).toISOString().slice(0, 10) : '',
      p.music.title,
      p.stats.plays,
      p.stats.likes,
      p.stats.comments,
      p.stats.saves,
      p.stats.shares,
    ]);
  }
  // BOM и «;»: так русский Excel открывает файл сразу таблицей.
  return `\uFEFF${rows.map((row) => row.map(csvCell).join(';')).join('\r\n')}\r\n`;
}

/** Профиль, который TikTok вписал в страницу; null — страница ещё не готова. */
function parseProfile(text) {
  try {
    const detail = JSON.parse(text).__DEFAULT_SCOPE__['webapp.user-detail'];
    const user = detail.userInfo?.user;
    if (detail.statusCode || !user?.uniqueId) return { found: false };
    return { found: true, nickname: user.nickname || '', avatar: user.avatarThumb || '' };
  } catch {
    return null;
  }
}

/** Пост в формате игры Repostless. Картинки фото-поста приезжают отдельно. */
const toGamePost = (post, kind) => ({
  id: post.id,
  type: post.type,
  kind,
  images: [],
  audio: null,
  authorUniqueId: post.author.username,
  authorNickname: post.author.nickname,
  authorAvatar: post.author.avatar,
  desc: post.description,
  musicTitle: post.music.title,
  cover: post.cover,
  createTime: post.created_at,
  stats: { likes: post.stats.likes, comments: post.stats.comments, saves: post.stats.saves, shares: post.stats.shares },
});

/** Задание игры из адреса вкладки: `repostless=12&reposts=20&likes=10`. null — это не игра. */
function parseGame(text) {
  const params = new URLSearchParams(text ?? '');
  if (!/^\d+$/.test(params.get('repostless') ?? '')) return null;
  const limit = (name) => {
    const value = params.get(name) ?? '';
    return /^\d{1,6}$/.test(value) ? Math.min(Number(value), GAME_POSTS) : GAME_POSTS;
  };
  return { host: Number(params.get('repostless')), limits: { reposts: limit('reposts'), likes: limit('likes') } };
}

/** Сколько постов собрать. Пусто или не число — все. */
const parseLimit = (text) => (/^[1-9]\d{0,5}$/.test(text ?? '') ? Number(text) : Infinity);

/** Общий итог по вкладкам: хоть одна дала посты — ok, иначе самое понятное объяснение. */
function combineStatus(statuses) {
  for (const status of ['ok', 'login']) if (statuses.includes(status)) return status;
  if (statuses.every((s) => s === 'private')) return 'private';
  return statuses.includes('error') ? 'error' : 'empty';
}
