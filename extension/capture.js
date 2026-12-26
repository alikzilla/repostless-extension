// Работает внутри страницы: передаёт панели ответы со списками репостов и лайков, которые TikTok загрузил сам.
// Своих запросов не делает и чужие не меняет.
(() => {
  const LISTS = { '/api/repost/item_list': 'reposts', '/api/favorite/item_list': 'likes' };
  const listOf = (url) => {
    try {
      const { pathname } = new URL(url, location.href);
      return Object.entries(LISTS).find(([path]) => pathname.startsWith(path))?.[1];
    } catch {
      return undefined;
    }
  };
  const report = (list, body) => document.dispatchEvent(new CustomEvent(`repost-collector:${list}`, { detail: body }));

  const originalFetch = window.fetch;
  window.fetch = async function (...args) {
    const response = await originalFetch.apply(this, args);
    const list = listOf(args[0] instanceof Request ? args[0].url : args[0]);
    if (list) {
      const copy = response.clone();
      (async () => {
        try {
          report(list, await copy.text());
        } catch {
          // Запрос отменили: страница запросит список снова.
        }
      })();
    }
    return response;
  };

  const originalOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    const list = listOf(url);
    if (list) {
      this.addEventListener('load', () => {
        const value = this.responseType === '' || this.responseType === 'text' ? this.responseText : this.response;
        report(list, typeof value === 'string' ? value : JSON.stringify(value));
      }, { once: true });
    }
    return originalOpen.call(this, method, url, ...rest);
  };
})();
