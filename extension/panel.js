// Кнопка на странице профиля и сам сбор: открыть вкладку и листать, пока TikTok отдаёт новые посты.
// Во вкладке, которую открыла игра Repostless, сбор идёт сам, под шторкой, и уходит странице ведущего.
(() => {
  const AUTOSTART = 'repost-collector:start';
  const GAME = 'repost-collector:game';
  const HASH = '#collect-reposts';
  const LISTS = {
    reposts: { kind: 'repost', tab: "[data-e2e='repost-tab'],[data-e2e='reposts-tab']" },
    likes: { kind: 'like', tab: "[data-e2e='liked-tab'],[data-e2e='likes-tab']" },
  };
  const LOGIN = "[data-e2e='top-login-button'],#top-right-action-bar-login-button";
  const CAPTCHA =
    "#captcha-verify-container-main-page,#tiktok-verify-ele,#captcha_container,.captcha-verify-container,[id*='captcha-verify'],iframe[src*='captcha']";
  const PROFILE_DATA = 'script#__UNIVERSAL_DATA_FOR_REHYDRATION__';
  const TAB_WAIT_MS = 20_000;
  const IDLE_MS = 20_000;
  // Ждать нечего: нет входа или TikTok сразу ответил пустотой.
  const HOPELESS_MS = 6_000;
  const PAUSE_MS = 400;
  /** Сколько постов с вкладки берём в игру: партия — до 8 на человека. */
  const GAME_POSTS = 40;

  const profileNick = () => decodeURIComponent(location.pathname).match(/^\/@([\w.]+)\/?$/)?.[1].toLowerCase() ?? null;
  const firstNick = profileNick();
  // Уходили на другую страницу без перезагрузки: собранное может быть чужим или с пропусками.
  let stale = false;
  let state = 'idle'; // idle | running | done
  let stopped = false;
  let game = null; // номер вкладки ведущего
  let wake = () => {};

  const found = {};
  for (const name of Object.keys(LISTS)) {
    const list = { posts: new Map(), hasMore: true, responses: 0, blank: 0 };
    found[name] = list;
    document.addEventListener(`repost-collector:${name}`, ({ detail }) => {
      if (profileNick() !== firstNick) stale = true;
      if (stale) return;
      const page = parsePage(detail);
      if (page) {
        list.responses += 1;
        list.hasMore = page.hasMore;
        for (const post of page.posts) if (!list.posts.has(post.id)) list.posts.set(post.id, post);
      } else {
        list.blank += 1;
      }
      wake();
    });
  }
  const { reposts } = found;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const nextResponse = (ms) =>
    new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  const visible = (selector) => [...document.querySelectorAll(selector)].find((el) => el.getClientRects().length);

  // --- Панель ---
  const host = document.createElement('div');
  host.id = 'repost-collector';
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = `
    <style>
      :host { all: initial; position: fixed; right: 88px; bottom: 24px; z-index: 2147483000; color-scheme: dark; }
      :host([hidden]) { display: none; }
      :host([data-curtain]) { inset: 0; display: grid; place-items: center; background: #161616; }
      .panel { box-sizing: border-box; width: 292px; padding: 14px; border-radius: 14px; background: #161616; color: #fff;
        font: 14px/1.4 system-ui, sans-serif; box-shadow: 0 0 0 1px #ffffff24, 0 10px 32px #0006; }
      p { margin: 0 0 12px; } p:empty { display: none; }
      strong { display: block; font-size: 16px; }
      .row { display: flex; gap: 8px; }
      button { flex: 1; min-height: 40px; padding: 0 12px; border: 0; border-radius: 9px; background: #333; color: #fff;
        font: 600 14px system-ui, sans-serif; cursor: pointer; }
      button:hover { background: #434343; }
      button.main { background: #d81f49; } button.main:hover { background: #bd163c; }
      button:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
    </style>
    <div class="panel">
      <p role="status"><strong></strong><span></span></p>
      <div class="row"></div>
    </div>`;
  const title = root.querySelector('strong');
  const note = root.querySelector('span');
  const row = root.querySelector('.row');

  function show(heading, text, buttons) {
    if (title.textContent !== heading) title.textContent = heading;
    if (note.textContent !== text) note.textContent = text;
    // Кнопки не пересоздаём без нужды, иначе они теряют фокус.
    const key = buttons.map((b) => b[0]).join('|');
    if (row.dataset.key === key) return;
    row.dataset.key = key;
    row.replaceChildren(
      ...buttons.map(([label, onClick, main]) => {
        const button = document.createElement('button');
        button.textContent = label;
        button.className = main ? 'main' : '';
        button.addEventListener('click', onClick);
        return button;
      }),
    );
  }

  const showIdle = () => show(`Репосты @${profileNick()}`, 'Листать самому не нужно.', [['Собрать все репосты', start, true]]);

  function showRunning(text) {
    const stop = ['Остановить', () => { stopped = true; wake(); }];
    if (game === null) {
      show(`Собрано: ${reposts.posts.size}`, text, [stop]);
      return;
    }
    // Ведущий тоже играет: сколько и чего нашлось, прячем за шторкой.
    show(`Собираю @${firstNick} для игры`, text, [stop]);
    void toHost({ e: 'progress', text });
  }

  function save(kind) {
    const list = [...reposts.posts.values()];
    const content = kind === 'csv'
      ? toCsv(list)
      : JSON.stringify({ username: firstNick, complete: !reposts.hasMore, count: list.length, reposts: list }, null, 2);
    const url = URL.createObjectURL(new Blob([content], { type: kind === 'csv' ? 'text/csv' : 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `reposts-${firstNick}.${kind}`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }

  function finish(reason) {
    state = 'done';
    const { size } = reposts.posts;
    if (!size) {
      show('Репостов нет', reason || 'Во вкладке пусто.', [['Повторить', reloadAndStart, true]]);
      return;
    }
    const files = [['Таблица', () => save('csv'), true], ['JSON', () => save('json')]];
    if (reposts.hasMore) show(`Собрано: ${size}, но это не все`, reason, [...files, ['Дальше', start]]);
    else show(`Готово: ${size}`, 'Это все репосты, которые отдал TikTok.', files);
  }

  // --- Сбор ---
  function reloadAndStart() {
    sessionStorage.setItem(AUTOSTART, '1');
    location.reload();
  }

  /** Ждёт человека у капчи. true — капча была. */
  async function waitOutCaptcha() {
    if (!visible(CAPTCHA)) return false;
    host.toggleAttribute('data-curtain', false);
    while (visible(CAPTCHA) && !stopped) {
      showRunning('TikTok показал капчу. Решите её, дальше всё пойдёт само.');
      await sleep(500);
    }
    host.toggleAttribute('data-curtain', game !== null);
    return true;
  }

  /** Ждёт, пока check() вернёт не-пустое. Время на капчу не считается. */
  async function poll(check, waitMs) {
    let since = Date.now();
    while (!stopped && Date.now() - since < waitMs()) {
      if (await waitOutCaptcha()) since = Date.now();
      const value = check();
      if (value) return value;
      await sleep(250);
    }
    return null;
  }

  /** Пролистать вкладку. Итог: done | stopped | login | hidden | left | blank | stalled. */
  async function collect(name, limit = Infinity) {
    const list = found[name];
    const tab = await poll(() => visible(LISTS[name].tab), () => (visible(LOGIN) ? HOPELESS_MS : TAB_WAIT_MS));
    if (stopped) return 'stopped';
    if (!tab) return visible(LOGIN) ? 'login' : 'hidden';
    sessionStorage.removeItem(AUTOSTART);
    tab.click();

    let lastCount = list.posts.size;
    let lastNew = Date.now();
    while (!stopped && list.posts.size < limit && (list.hasMore || !list.responses)) {
      if (profileNick() !== firstNick) return 'left';
      if (await waitOutCaptcha()) lastNew = Date.now();
      showRunning(document.hidden ? 'Вернитесь на эту вкладку: в фоне сбор почти стоит.' : 'Не закрывайте вкладку, идёт сбор.');
      // Закрытые лайки TikTok показывает заглушкой, вообще без запроса.
      const hopeless = !list.responses && (list.blank || name === 'likes');
      if (list.posts.size > lastCount || document.hidden) {
        lastCount = list.posts.size;
        lastNew = Date.now();
      } else if (Date.now() - lastNew > (hopeless ? HOPELESS_MS : IDLE_MS)) {
        return list.blank && !list.responses ? 'blank' : 'stalled';
      }
      // Небольшой сдвиг вверх: у самого низа страница не замечает прокрутку.
      const arrived = nextResponse(1500);
      window.scrollTo(0, document.documentElement.scrollHeight - innerHeight - 600);
      await sleep(50);
      window.scrollTo(0, document.documentElement.scrollHeight);
      await arrived;
      await sleep(PAUSE_MS);
    }
    return stopped ? 'stopped' : 'done';
  }

  const REASON = {
    done: '',
    stopped: 'Сбор остановлен.',
    login: 'Войдите в TikTok в этом браузере и нажмите «Повторить».',
    hidden: 'Вкладка репостов не видна. Возможно, автор её скрыл.',
    left: 'Вы ушли со страницы профиля.',
    blank: 'TikTok ответил без данных. Попробуйте позже.',
    stalled: 'TikTok перестал отдавать новые посты.',
  };

  async function start() {
    if (state === 'running') return;
    if (stale || profileNick() !== firstNick) {
      reloadAndStart();
      return;
    }
    state = 'running';
    stopped = false;
    let reason;
    try {
      showRunning('Открываю вкладку репостов…');
      reason = REASON[await collect('reposts')];
    } catch (error) {
      console.error('[repost-collector]', error);
      reason = 'Что-то сломалось. Обновите страницу и попробуйте ещё раз.';
    }
    sessionStorage.removeItem(AUTOSTART);
    finish(reason);
  }

  // --- Сбор для игры ---
  const toHost = (payload) => chrome.runtime.sendMessage({ e: 'toHost', host: game, payload: { ...payload, nick: firstNick } });

  async function dataUrl(url) {
    const response = await fetch(url, { credentials: 'omit', cache: 'no-store' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const blob = await response.blob();
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  }

  /** Видео, которые автор запретил встраивать, в игре не покажутся. */
  async function embeddable(post) {
    if (post.type === 'photo') return post.images.length > 0;
    try {
      const response = await fetch(`/oembed?url=${encodeURIComponent(post.url)}`, { credentials: 'omit' });
      return response.ok || response.status === 429;
    } catch {
      return true; // сеть моргнула: в игре есть «Пропустить»
    }
  }

  function gameStatus(name, outcome) {
    const list = found[name];
    if (list.posts.size) return 'ok';
    if (outcome === 'hidden') return 'private';
    if (outcome === 'login') return 'login';
    if (list.responses) return 'empty';
    return name === 'likes' ? 'private' : 'error';
  }

  async function sendPosts() {
    const queue = [];
    const seen = new Set();
    for (const [name, { kind }] of Object.entries(LISTS)) {
      for (const post of [...found[name].posts.values()].slice(0, GAME_POSTS)) {
        if (!seen.has(post.id)) queue.push([post, kind]);
        seen.add(post.id);
      }
    }
    let sent = 0;
    const worker = async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const [post, kind] = next;
        showRunning('Проверяю посты и отправляю в игру…');
        if (!(await embeddable(post))) continue;
        const media = { images: [], audio: null };
        if (post.type === 'photo') {
          try {
            media.images = await Promise.all(post.images.map(dataUrl));
          } catch {
            continue; // без картинок фото-пост не показать
          }
          media.audio = post.music.url ? await dataUrl(post.music.url).catch(() => null) : null;
        }
        await toHost({ e: 'post', post: toGamePost(post, kind), media });
        sent += 1;
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    return sent;
  }

  async function runGame() {
    state = 'running';
    host.toggleAttribute('data-curtain', true);
    let result;
    try {
      showRunning('Открываю профиль…');
      const profile = await poll(() => parseProfile(document.querySelector(PROFILE_DATA)?.textContent), () => TAB_WAIT_MS);
      if (profile && !profile.found) {
        result = { status: 'not_found' };
      } else {
        const sources = {};
        for (const name of Object.keys(LISTS)) sources[name] = gameStatus(name, await collect(name, GAME_POSTS));
        const sent = await sendPosts();
        const status = combineStatus(Object.values(sources));
        result = { status: status === 'ok' && !sent ? 'empty' : status, sources };
        if (profile) result.profile = { nickname: profile.nickname, avatar: profile.avatar };
      }
    } catch (error) {
      console.error('[repost-collector]', error);
      result = { status: 'error', error: String(error) };
    }
    sessionStorage.removeItem(GAME);
    show('Готово', 'Можно вернуться в игру.', []);
    await toHost({ e: 'done', result });
  }

  function refresh() {
    const nick = profileNick();
    if (nick !== firstNick && !stale) {
      stale = true;
      stopped = true;
      wake();
    }
    host.hidden = !nick && game === null;
    if (nick && game === null && state !== 'running' && (state === 'idle' || stale)) showIdle();
  }

  // Защитная страница TikTok перезагружается сама, поэтому задание помним в sessionStorage этой вкладки.
  const clearHash = () => history.replaceState(history.state, '', location.pathname + location.search);
  const gameHash = location.hash.match(/^#repostless=(\d+)$/)?.[1];
  if (gameHash) {
    sessionStorage.setItem(GAME, gameHash);
    clearHash();
  } else if (location.hash === HASH) {
    sessionStorage.setItem(AUTOSTART, '1');
    clearHash();
  }
  if (firstNick && sessionStorage.getItem(GAME)) game = Number(sessionStorage.getItem(GAME));

  document.documentElement.append(host);
  refresh();
  setInterval(refresh, 500);
  if (game !== null) runGame();
  else if (firstNick && sessionStorage.getItem(AUTOSTART)) start();
})();
