// ==UserScript==
// @name         X 视频下载
// @namespace    https://tampermonkey.local
// @version      1.0
// @description  拦截 X 的接口响应提取视频 mp4 直链，在含视频的推文操作栏注入下载按钮，点击后选择清晰度直接下载
// @match        https://x.com/*
// @match        https://twitter.com/*
// @icon         https://abs.twimg.com/favicons/twitter.3.ico
// @grant        unsafeWindow
// @grant        GM_download
// @connect      video.twimg.com
// @run-at       document-start
// ==/UserScript==

(function () {
    'use strict';

    // 推文 id -> 清晰度列表，随浏览过程不断累积
    const videoCache = new Map();

    // 只收 mp4：HLS(m3u8) 需要下载分片再合并，不在本脚本范围内
    const MP4_TYPE = 'video/mp4';

    // 缓存条数上限，防止长时间刷时间线导致内存无限增长
    const MAX_CACHE = 500;

    // DOM 高频变动时的扫描节流间隔
    const SCAN_DELAY = 300;

    const BTN_CLASS = 'x-vdl__btn';
    const MENU_CLASS = 'x-vdl__menu';
    const SVG_NS = 'http://www.w3.org/2000/svg';

    // ---- 直链解析（纯函数） ----

    // 从任意 X 链接里取推文 id，形如 /user/status/1234567890
    function tweetIdFromUrl(url) {
        const m = /\/status\/(\d+)/.exec(url || '');
        return m ? m[1] : '';
    }

    // 从直链路径里取分辨率，形如 .../vid/avc1/1280x720/xxx.mp4
    function resolutionFromUrl(url) {
        const m = /\/(\d+)x(\d+)\//.exec(url || '');
        return m ? { width: Number(m[1]), height: Number(m[2]) } : null;
    }

    // 过滤出 mp4、补上分辨率标签，按码率从高到低排序
    function normalizeVariants(variants) {
        return (variants || [])
            .filter((v) => v && v.url && v.content_type === MP4_TYPE)
            .map((v) => {
                const res = resolutionFromUrl(v.url);
                return {
                    url: v.url,
                    bitrate: Number(v.bitrate) || 0,
                    height: res ? res.height : 0,
                    label: res ? `${res.width}×${res.height}` : '原始画质',
                };
            })
            .sort((a, b) => b.bitrate - a.bitrate || b.height - a.height);
    }

    // 递归遍历响应 JSON，收集所有 { tweetId, variants }。
    // 不绑定具体 GraphQL 端点或字段路径，只认 video_info.variants，
    // X 调整接口结构时只要这个字段名不变就仍然有效。
    function collectVideos(data) {
        const found = [];

        function walk(node, ctxId) {
            if (!node || typeof node !== 'object') return;

            if (Array.isArray(node)) {
                for (const item of node) walk(item, ctxId);
                return;
            }

            // 推文对象自带 id_str / rest_id，作为下层 media 的归属上下文
            const selfId = typeof node.id_str === 'string' ? node.id_str
                : typeof node.rest_id === 'string' ? node.rest_id : '';
            const nextId = /^\d+$/.test(selfId) ? selfId : ctxId;

            if (node.video_info && Array.isArray(node.video_info.variants)) {
                const variants = normalizeVariants(node.video_info.variants);
                // media 自身的 expanded_url 指向所属推文，比上下文 id 更可靠
                // （引用推文嵌套时上下文可能串到外层推文上）
                const id = tweetIdFromUrl(node.expanded_url) || nextId;
                if (id && variants.length) found.push({ tweetId: id, variants });
            }

            for (const key of Object.keys(node)) walk(node[key], nextId);
        }

        walk(data, '');
        return found;
    }

    function cacheVideos(list) {
        for (const item of list) {
            // 同一条推文会出现在多个响应里，保留清晰度更全的那份
            const old = videoCache.get(item.tweetId);
            if (!old || item.variants.length > old.length) {
                videoCache.set(item.tweetId, item.variants);
            }
        }
        // 超出上限按插入顺序淘汰最旧的
        while (videoCache.size > MAX_CACHE) {
            videoCache.delete(videoCache.keys().next().value);
        }
    }

    // ---- 响应拦截 ----

    // 只处理 X 自家接口，其余请求不做解析以免浪费 CPU
    function isApiUrl(url) {
        return /\/i\/api\/|\/graphql\/|api\.(x|twitter)\.com/.test(url || '');
    }

    function ingestText(text) {
        try {
            cacheVideos(collectVideos(JSON.parse(text)));
        } catch (e) {
            // 非 JSON 或结构异常，直接忽略
        }
    }

    function hookFetch(win) {
        const origFetch = win.fetch;
        if (typeof origFetch !== 'function') return;

        win.fetch = function (...args) {
            const result = origFetch.apply(this, args);
            if (!result || typeof result.then !== 'function') return result;

            return result.then((res) => {
                const input = args[0];
                const url = input && input.url ? input.url : input;
                // clone 后再读，避免消费掉页面自己要用的 body
                if (res && res.ok && isApiUrl(String(url))) {
                    res.clone().text().then(ingestText).catch(() => {});
                }
                return res;
            });
        };
    }

    function hookXhr(win) {
        const proto = win.XMLHttpRequest && win.XMLHttpRequest.prototype;
        if (!proto) return;

        const origOpen = proto.open;
        proto.open = function (method, url, ...rest) {
            this.__xvdlUrl = String(url || '');
            return origOpen.call(this, method, url, ...rest);
        };

        const origSend = proto.send;
        proto.send = function (...args) {
            if (isApiUrl(this.__xvdlUrl)) {
                // XHR 实例可能被复用，先移除上一次注册的监听，避免重复解析
                if (this.__xvdlHandler) {
                    this.removeEventListener('load', this.__xvdlHandler);
                }
                const handler = () => {
                    try {
                        // responseType 为 blob/arraybuffer 时读 responseText 会抛错
                        if (!this.responseType || this.responseType === 'text') {
                            ingestText(this.responseText);
                        } else if (this.responseType === 'json') {
                            cacheVideos(collectVideos(this.response));
                        }
                    } catch (e) {
                        // 读不到就算了，不影响页面本身
                    }
                };
                this.__xvdlHandler = handler;
                this.addEventListener('load', handler);
            }
            return origSend.apply(this, args);
        };
    }

    // ---- 推文信息提取 ----

    // 时间戳链接的 href 必定是 /<作者>/status/<id>，比其它链接可靠
    function statusHref(article) {
        const timeEl = article.querySelector('time');
        const anchor = timeEl && timeEl.closest ? timeEl.closest('a[href*="/status/"]') : null;
        const href = anchor ? anchor.getAttribute('href') : '';
        // 详情页主推文不带时间链接，退回地址栏
        return href || location.pathname;
    }

    function authorOf(article) {
        const m = /^\/([^/]+)\/status\//.exec(statusHref(article));
        return m ? m[1] : 'x';
    }

    function buildFileName(author, tweetId, variant) {
        const quality = variant.height ? `-${variant.height}p` : '';
        return `${author}-${tweetId}${quality}.mp4`;
    }

    // ---- UI ----

    function injectStyles() {
        const css = `
.${BTN_CLASS} {
    display: flex;
    align-items: center;
    justify-content: center;
    background: none;
    border: none;
    color: #999;
    cursor: pointer;
    padding: 6px;
    margin-left: 4px;
    border-radius: 999px;
}
.${BTN_CLASS}:hover {
    color: rgb(29, 155, 240);
    background: rgba(29, 155, 240, 0.12);
}
.${MENU_CLASS} {
    position: fixed;
    z-index: 99999;
    min-width: 168px;
    padding: 4px 0;
    border-radius: 10px;
    background: rgba(21, 24, 28, 0.97);
    box-shadow: 0 4px 20px rgba(0, 0, 0, 0.45);
    font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
    font-size: 14px;
}
.${MENU_CLASS} .x-vdl__item {
    display: block;
    width: 100%;
    padding: 8px 14px;
    background: none;
    border: none;
    color: #e7e9ea;
    text-align: left;
    cursor: pointer;
    font-size: 14px;
}
.${MENU_CLASS} .x-vdl__item:hover {
    background: rgba(255, 255, 255, 0.1);
}
.${MENU_CLASS} .x-vdl__tip {
    padding: 8px 14px;
    color: #8b98a5;
    line-height: 1.5;
}`;
        const style = document.createElement('style');
        style.textContent = css;
        // document-start 时 head 可能还不存在
        (document.head || document.documentElement).appendChild(style);
    }

    function closeMenu() {
        const open = document.querySelector('.' + MENU_CLASS);
        if (open) open.remove();
    }

    function buildMenu(tweetId, author) {
        const menu = document.createElement('div');
        menu.className = MENU_CLASS;

        const variants = videoCache.get(tweetId);
        if (!variants || !variants.length) {
            const tip = document.createElement('div');
            tip.className = 'x-vdl__tip';
            tip.textContent = '未捕获到直链，刷新页面后重试';
            menu.appendChild(tip);
            return menu;
        }

        for (const v of variants) {
            const item = document.createElement('button');
            item.type = 'button';
            item.className = 'x-vdl__item';
            item.textContent = v.bitrate
                ? `${v.label} · ${Math.round(v.bitrate / 1000)} kbps`
                : v.label;
            item.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                downloadVideo(v.url, buildFileName(author, tweetId, v));
                closeMenu();
            });
            menu.appendChild(item);
        }
        return menu;
    }

    function openMenu(btn, tweetId, author) {
        closeMenu();
        const menu = buildMenu(tweetId, author);
        document.body.appendChild(menu);

        // 先挂载再量宽高，贴按钮下方并钳制在视口内
        const rect = btn.getBoundingClientRect();
        const width = menu.offsetWidth || 168;
        const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
        menu.style.top = `${rect.bottom + 6}px`;
        menu.style.left = `${left}px`;

        // 延后注册，避免当前这次点击立刻把菜单关掉
        setTimeout(() => document.addEventListener('click', closeMenu, { once: true }), 0);
    }

    function downloadVideo(url, name) {
        // GM_download 可以指定文件名；跨域直链用 <a download> 会被浏览器忽略文件名
        try {
            GM_download({
                url,
                name,
                onerror: () => window.open(url, '_blank'),
                ontimeout: () => window.open(url, '_blank'),
            });
        } catch (e) {
            window.open(url, '_blank');
        }
    }

    // ---- 按钮注入 ----

    // GIF 在 X 上同样是 mp4，videoPlayer 容器一致
    function hasVideo(article) {
        return !!article.querySelector('[data-testid="videoPlayer"], [data-testid="videoComponent"], video');
    }

    // 线性下载图标，stroke 用 currentColor 跟随按钮的灰/蓝状态
    function createDownloadIcon() {
        const svg = document.createElementNS(SVG_NS, 'svg');
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('width', '20');
        svg.setAttribute('height', '20');
        svg.setAttribute('fill', 'none');
        svg.setAttribute('stroke', 'currentColor');
        svg.setAttribute('stroke-width', '1.8');
        svg.setAttribute('stroke-linecap', 'round');
        svg.setAttribute('stroke-linejoin', 'round');
        svg.setAttribute('aria-hidden', 'true');

        for (const d of ['M12 3v12', 'm7 10 5 5 5-5', 'M5 21h14']) {
            const path = document.createElementNS(SVG_NS, 'path');
            path.setAttribute('d', d);
            svg.appendChild(path);
        }
        return svg;
    }

    function injectButton(article) {
        if (article.querySelector('.' + BTN_CLASS)) return;
        if (!hasVideo(article)) return;

        const group = article.querySelector('div[role="group"]');
        if (!group) return;

        const tweetId = tweetIdFromUrl(statusHref(article));
        if (!tweetId) return;

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = BTN_CLASS;
        btn.title = '下载视频';
        btn.appendChild(createDownloadIcon());
        btn.addEventListener('click', (e) => {
            e.preventDefault();
            // 不阻止冒泡的话会触发 X 的「打开推文详情」
            e.stopPropagation();
            openMenu(btn, tweetId, authorOf(article));
        });

        group.appendChild(btn);
    }

    function scan() {
        for (const article of document.querySelectorAll('article')) {
            injectButton(article);
        }
    }

    // ---- 启动 ----

    // hook 必须早于页面发起第一个接口请求，因此 @run-at document-start；
    // 此时脚本在沙箱里，要改的是页面上下文的 fetch/XHR
    const pageWin = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
    hookFetch(pageWin);
    hookXhr(pageWin);

    let scanTimer = 0;

    function start() {
        injectStyles();
        scan();
        // X 是 SPA，推文持续动态插入，节流后增量注入
        const observer = new MutationObserver(() => {
            if (scanTimer) return;
            scanTimer = setTimeout(() => {
                scanTimer = 0;
                scan();
            }, SCAN_DELAY);
        });
        observer.observe(document.body, { childList: true, subtree: true });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', start);
    } else {
        start();
    }

    // 暴露纯函数便于单元测试（仅测试用途）
    globalThis.__xVideoDownload = {
        collectVideos,
        normalizeVariants,
        tweetIdFromUrl,
        resolutionFromUrl,
        buildFileName,
        cacheVideos,
        isApiUrl,
        videoCache,
    };
})();
