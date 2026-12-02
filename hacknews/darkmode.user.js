// ==UserScript==
// @name         Hacker News 深色模式
// @namespace    https://tampermonkey.local
// @version      1.0
// @description  跟随系统深色模式，为 Hacker News 反色显示
// @match        https://news.ycombinator.com/*
// @icon         https://news.ycombinator.com/y18.svg
// @grant        none
// @run-at       document-start
// ==/UserScript==

(function () {
    'use strict';

    const style = document.createElement('style');
    style.textContent = `
@media (prefers-color-scheme: dark) {
    html {
        filter: invert(1) hue-rotate(180deg);
        background: #fff;
    }
}`;
    (document.head || document.documentElement).appendChild(style);
})();
