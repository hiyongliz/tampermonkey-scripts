// ==UserScript==
// @name         隐藏即刻web版打开按钮、品牌div、特定style的a标签和wrap div
// @namespace    http://tampermonkey.net/
// @version      2.0
// @description  隐藏即刻网页版中的"在web版打开"按钮等元素，检测到"在web版打开"字样时自动刷新页面
// @author       YourName
// @match        https://*.okjike.com/*
// @icon         data:image/png;base64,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
// @grant        none
// ==/UserScript==

(function() {
    'use strict';

    const MAX_RETRIES = 5;
    const STORAGE_KEY = 'ojike_reload_count';

    function getReloadCount() {
        return parseInt(sessionStorage.getItem(STORAGE_KEY) || '0', 10);
    }

    function reloadPage() {
        const count = getReloadCount();
        if (count >= MAX_RETRIES) return false;
        sessionStorage.setItem(STORAGE_KEY, String(count + 1));
        location.reload();
        return true;
    }

    function resetReloadCount() {
        sessionStorage.removeItem(STORAGE_KEY);
    }

    function hasTargetText() {
        return document.body && document.body.textContent.includes('在web版打开');
    }

    // 隐藏指定元素的函数
    function hideTargetElements() {
        // 1. 隐藏具有 style="opacity:1;pointer-events:auto" 的a标签
        const styleTags = document.querySelectorAll('a[style]');
        styleTags.forEach(element => {
            const styleAttr = element.getAttribute('style');
            if (styleAttr &&
                styleAttr.includes('opacity:1') &&
                styleAttr.includes('pointer-events:auto')) {
                element.style.display = 'none';
                element.remove();
            }
        });

        // 2. 隐藏class中包含"wrap"的div标签
        const wrapDivs = document.querySelectorAll('div[class*="jsx-994028474 wrap"]');
        wrapDivs.forEach(element => {
            element.style.display = 'none';
            element.remove();
        });
    }

    function init() {
        // 检测到"在web版打开"则刷新页面
        if (hasTargetText()) {
            if (reloadPage()) return;
        }

        // 页面正常加载，重置计数
        resetReloadCount();

        // 隐藏目标元素
        hideTargetElements();

        // 使用MutationObserver监控DOM变化
        const observer = new MutationObserver(function(mutations) {
            // 检测到"在web版打开"则刷新
            if (hasTargetText()) {
                observer.disconnect();
                if (reloadPage()) return;
            }

            mutations.forEach(function(mutation) {
                if (mutation.type === 'childList') {
                    mutation.addedNodes.forEach(function(node) {
                        if (node.nodeType === Node.ELEMENT_NODE) {
                            let shouldCheckNode = false;
                            if (node.textContent) {
                                if (node.textContent.includes('在web版打开') ||
                                    node.textContent.includes('即刻App') ||
                                    node.textContent.includes('年轻人的同好社区') ||
                                    node.textContent.includes('下载')) {
                                    shouldCheckNode = true;
                                }
                            }

                            if (node.tagName === 'A' && node.getAttribute('style')) {
                                const styleAttr = node.getAttribute('style');
                                if (styleAttr &&
                                    styleAttr.includes('opacity:1') &&
                                    styleAttr.includes('pointer-events:auto')) {
                                    shouldCheckNode = true;
                                }
                            }

                            if (node.tagName === 'DIV' && node.className &&
                                node.className.includes && node.className.includes('wrap')) {
                                shouldCheckNode = true;
                            }

                            if (shouldCheckNode) {
                                hideTargetElements();
                            }

                            const childElements = node.querySelectorAll && node.querySelectorAll('*');
                            if (childElements) {
                                Array.from(childElements).forEach(child => {
                                    if (child.textContent && (
                                        child.textContent.includes('在web版打开') ||
                                        child.textContent.includes('即刻App') ||
                                        child.textContent.includes('年轻人的同好社区') ||
                                        child.textContent.includes('下载')
                                    )) {
                                        hideTargetElements();
                                    }

                                    if (child.tagName === 'A' && child.getAttribute('style')) {
                                        const styleAttr = child.getAttribute('style');
                                        if (styleAttr &&
                                            styleAttr.includes('opacity:1') &&
                                            styleAttr.includes('pointer-events:auto')) {
                                            hideTargetElements();
                                        }
                                    }

                                    if (child.tagName === 'DIV' && child.className &&
                                        child.className.includes && child.className.includes('wrap')) {
                                        hideTargetElements();
                                    }
                                });
                            }
                        }
                    });
                }
            });
        });

        observer.observe(document.body, {
            childList: true,
            subtree: true
        });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
