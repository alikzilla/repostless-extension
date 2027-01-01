// Кнопка на странице профиля и сам сбор: открыть вкладку и листать, пока не наберётся нужное число
// или TikTok не перестанет отдавать новые посты.
// Во вкладке, которую открыла игра Repostless, сбор идёт сам, под шторкой, и уходит странице ведущего.
(() => {
  const AUTOSTART = 'repost-collector:start';
  const GAME = 'repost-collector:game';
  const LISTS = {
    reposts: { kind: 'repost', label: 'Репосты', tab: "[data-e2e='repost-tab'],[data-e2e='reposts-tab']" },
    likes: { kind: 'like', label: 'Лайки', tab: "[data-e2e='liked-tab'],[data-e2e='likes-tab']" },
  };
  const LOGIN = "[data-e2e='top-login-button'],#top-right-action-bar-login-button";
  const CAPTCHA =
    "#captcha-verify-container-main-page,#tiktok-verify-ele,#captcha_container,.captcha-verify-container,[id*='captcha-verify'],iframe[src*='captcha']";
  const PROFILE_DATA = 'script#__UNIVERSAL_DATA_FOR_REHYDRATION__';
  const TAB_WAIT_MS = 20_000;
  const IDLE_MS = 20_000;
  // Ждать нечего: нет входа или TikTok сразу ответил пустотой.
  const HOPELESS_MS = 6_000;
  /** Вкладку свернули: Chrome её почти не листает. Столько ждём и отдаём то, что уже есть. */
  const HIDDEN_MS = 60_000;
  const PAUSE_MS = 400;

  const profileNick = () => decodeURIComponent(location.pathname).match(/^\/@([\w.]+)\/?$/)?.[1].toLowerCase() ?? null;
  const firstNick = profileNick();
  // Уходили на другую страницу без перезагрузки: собранное может быть чужим или с пропусками.
  let stale = false;
  let state = 'idle'; // idle | running | done
  let stopped = false;
  let game = null; // номер вкладки ведущего
  /** Сколько собрать с каждой вкладки. 0 — вкладку не открываем. */
  let limits = { reposts: Infinity, likes: 0 };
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
  /** TikTok отдаёт посты пачками, лишнее из последней пачки не считаем. */
  const taken = (name) => Math.min(found[name].posts.size, limits[name]);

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
      .limit { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 12px; }
      .limit[hidden] { display: none; }
      .limit input { box-sizing: border-box; width: 96px; min-height: 40px; padding: 0 10px; border: 1px solid #666; border-radius: 9px;
        background: #222; color: #fff; font: inherit; }
      .bars:empty { display: none; }
      .bars { display: grid; gap: 10px; margin-bottom: 14px; }
      .bars label { display: grid; grid-template-columns: 1fr auto; gap: 4px; font-variant-numeric: tabular-nums; }
      .bars progress { grid-column: 1 / -1; width: 100%; height: 8px; appearance: none; border: 0; border-radius: 4px; overflow: hidden; background: #333; }
      .bars progress::-webkit-progress-bar { background: #333; }
      .bars progress::-webkit-progress-value { background: #fe2c55; transition: width .3s; }
      .row { display: flex; gap: 8px; }
      button { flex: 1; min-height: 40px; padding: 0 12px; border: 0; border-radius: 9px; background: #333; color: #fff;
        font: 600 14px system-ui, sans-serif; cursor: pointer; }
      button:hover { background: #434343; }
      button.main { background: #d81f49; } button.main:hover { background: #bd163c; }
      button:focus-visible, input:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
    </style>
    <div class="panel">
      <p role="status"><strong></strong><span></span></p>
      <div class="bars"></div>
      <label class="limit" hidden>Сколько репостов <input type="number" min="1" step="1" placeholder="Все"></label>
      <div class="row"></div>
    </div>`;
  const title = root.querySelector('strong');
  const note = root.querySelector('span');
  const row = root.querySelector('.row');
  const bars = root.querySelector('.bars');
  const limitLabel = root.querySelector('.limit');
  const limitInput = limitLabel.querySelector('input');
  limitInput.addEventListener('input', () => showIdle());

  /** «Репосты 12 из 20» с полоской для каждой вкладки, у которой есть предел. */
  function showBars(names) {
    if (bars.children.length !== names.length) {
      bars.replaceChildren(
        ...names.map(() => {
          const label = document.createElement('label');
          label.append(document.createElement('span'), document.createElement('b'), document.createElement('progress'));
          return label;
        }),
      );
    }
    names.forEach((name, i) => {
      const [text, count, bar] = bars.children[i].children;
      text.textContent = LISTS[name].label;
      count.textContent = `${taken(name)} из ${limits[name]}`;
      bar.max = limits[name];
      bar.value = taken(name);
    });
  }

  function show(heading, text, buttons, { progress = [], ask = false } = {}) {
    showBars(progress);
    limitLabel.hidden = !ask;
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

  function showIdle() {
    const limit = parseLimit(limitInput.value);
    const label = limit === Infinity ? 'Собрать все репосты' : `Собрать ${limit}`;
    const go = () => {
      limits.reposts = parseLimit(limitInput.value);
      start();
    };
    show(`Репосты @${profileNick()}`, 'Листать самому не нужно.', [[label, go, true]], { ask: true });
  }

  function showRunning(text) {
    const stop = ['Остановить', () => { stopped = true; wake(); }];
    if (game === null) {
      const progress = limits.reposts === Infinity ? [] : ['reposts'];
      show(`Собрано: ${taken('reposts')}`, text, [stop], { progress });
      return;
    }
    // Ведущий тоже играет: сами посты прячем за шторкой, а сколько их нашлось, показываем.
    const progress = Object.keys(LISTS).filter((name) => limits[name]);
    show(`Собираю @${firstNick} для игры`, text, [stop], { progress });
    void toHost({ e: 'progress', text, reposts: taken('reposts'), likes: taken('likes') });
  }

  function save(kind) {
    const list = [...reposts.posts.values()].slice(0, limits.reposts);
    const content = kind === 'csv'
      ? toCsv(list)
      : JSON.stringify({ username: firstNick, complete: !reposts.hasMore && list.length === reposts.posts.size, count: list.length, reposts: list }, null, 2);
    const url = URL.createObjectURL(new Blob([content], { type: kind === 'csv' ? 'text/csv' : 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `reposts-${firstNick}.${kind}`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }

  function finish(reason) {
    state = 'done';
    const size = taken('reposts');
    if (!size) {
      show('Репостов нет', reason || 'Во вкладке пусто.', [['Повторить', reloadAndStart, true]]);
      return;
    }
    const files = [['Таблица', () => save('csv'), true], ['JSON', () => save('json')]];
    const more = reposts.hasMore || size < reposts.posts.size;
    if (more && size === limits.reposts) {
      const next = () => {
        limits.reposts += size;
        start();
      };
      show(`Готово: ${size}`, 'Собрано столько, сколько вы указали.', [...files, ['Ещё', next]]);
    } else if (reposts.hasMore) show(`Собрано: ${size}, но это не все`, reason, [...files, ['Дальше', start]]);
    else show(`Готово: ${size}`, 'Это все репосты, которые отдал TikTok.', files);
  }

  // --- Сбор ---
  function reloadAndStart() {
    sessionStorage.setItem(AUTOSTART, String(limits.reposts));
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
  async function collect(name) {
    const list = found[name];
    const limit = limits[name];
    const tab = await poll(() => visible(LISTS[name].tab), () => (visible(LOGIN) ? HOPELESS_MS : TAB_WAIT_MS));
    if (stopped) return 'stopped';
    if (!tab) return visible(LOGIN) ? 'login' : 'hidden';
    sessionStorage.removeItem(AUTOSTART);
    tab.click();

    let lastCount = list.posts.size;
    let lastNew = Date.now();
    let wasHidden = document.hidden;
    while (!stopped && list.posts.size < limit && (list.hasMore || !list.responses)) {
      if (profileNick() !== firstNick) return 'left';
      if (await waitOutCaptcha()) lastNew = Date.now();
      showRunning(document.hidden ? 'Вернитесь на эту вкладку: в фоне сбор почти стоит.' : 'Не закрывайте вкладку, идёт сбор.');
      // Закрытые лайки TikTok показывает заглушкой, вообще без запроса.
      const hopeless = !list.responses && (list.blank || name === 'likes');
      const patience = document.hidden ? HIDDEN_MS : hopeless ? HOPELESS_MS : IDLE_MS;
      if (list.posts.size > lastCount || document.hidden !== wasHidden || (document.hidden && !Object.values(found).some((l) => l.posts.size))) {
        lastCount = list.posts.size;
        wasHidden = document.hidden;
        lastNew = Date.now();
      } else if (Date.now() - lastNew > patience) {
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

  /** Проверяет пост и отдаёт его игре вместе с картинками. false — показать его не получится. */
  async function sendPost(post, kind) {
    if (!(await embeddable(post))) return false;
    const media = { images: [], audio: null };
    if (post.type === 'photo') {
      try {
        media.images = await Promise.all(post.images.map(dataUrl));
      } catch {
        return false; // без картинок фото-пост не показать
      }
      media.audio = post.music.url ? await dataUrl(post.music.url).catch(() => null) : null;
    }
    await toHost({ e: 'post', post: toGamePost(post, kind), media });
    return true;
  }

  async function sendPosts() {
    const total = Object.keys(LISTS).reduce((sum, name) => sum + taken(name), 0);
    const seen = new Set();
    let sent = 0;
    for (const [name, { kind }] of Object.entries(LISTS)) {
      const spare = [...found[name].posts.values()].filter((post) => !seen.has(post.id));
      let left = limits[name];
      // Вместо постов, которые показать нельзя, берём следующие из уже загруженных.
      while (left > 0 && spare.length) {
        const batch = spare.splice(0, left);
        const worker = async () => {
          for (let post = batch.shift(); post; post = batch.shift()) {
            seen.add(post.id);
            showRunning(`Проверяю посты и отправляю в игру: ${sent} из ${total}`);
            if (!(await sendPost(post, kind))) continue;
            sent += 1;
            left -= 1;
          }
        };
        await Promise.all([worker(), worker(), worker(), worker()]);
      }
    }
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
        for (const name of Object.keys(LISTS)) if (limits[name]) sources[name] = gameStatus(name, await collect(name));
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
  const own = location.hash.match(/^#collect-reposts(?:=(\d+))?$/);
  if (parseGame(location.hash.slice(1))) {
    sessionStorage.setItem(GAME, location.hash.slice(1));
    clearHash();
  } else if (own) {
    sessionStorage.setItem(AUTOSTART, own[1] ?? 'all');
    clearHash();
  }
  const task = firstNick ? parseGame(sessionStorage.getItem(GAME)) : null;
  if (task) {
    game = task.host;
    limits = task.limits;
  }

  document.documentElement.append(host);
  refresh();
  setInterval(refresh, 500);
  if (game !== null) runGame();
  else if (firstNick && sessionStorage.getItem(AUTOSTART)) {
    limits.reposts = parseLimit(sessionStorage.getItem(AUTOSTART));
    start();
  }
})();
