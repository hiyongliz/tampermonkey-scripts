const fs = require('fs')
const path = require('path')
const vm = require('vm')
const assert = require('assert')

const scriptPath = path.join(__dirname, '..', 'x', 'video-download.user.js')
const scriptSource = fs.readFileSync(scriptPath, 'utf8')

// 轻量元素 mock：够 createElement 出来的节点用
function elMock(tagName = 'div') {
  return {
    tagName: tagName.toUpperCase(),
    textContent: '',
    className: '',
    type: '',
    title: '',
    style: {},
    children: [],
    offsetWidth: 168,
    _listeners: {},
    appendChild(child) { this.children.push(child); return child },
    remove() {},
    addEventListener(type, fn) { (this._listeners[type] ||= []).push(fn) },
    getBoundingClientRect() { return { left: 100, bottom: 200 } },
    querySelector: () => null,
    querySelectorAll: () => [],
    dispatch(type, event = {}) {
      for (const fn of this._listeners[type] || []) fn({ preventDefault() {}, stopPropagation() {}, ...event })
    },
  }
}

// 一个可被 hook 的假页面 window
function makePageWindow() {
  function FakeXhr() { this._listeners = {} }
  FakeXhr.prototype.open = function (method, url) { this._openedWith = [method, url] }
  FakeXhr.prototype.send = function () { this._sent = true }
  FakeXhr.prototype.addEventListener = function (type, fn) { (this._listeners[type] ||= []).push(fn) }
  FakeXhr.prototype.removeEventListener = function (type, fn) {
    this._listeners[type] = (this._listeners[type] || []).filter((f) => f !== fn)
  }
  FakeXhr.prototype.fireLoad = function () {
    for (const fn of this._listeners.load || []) fn.call(this)
  }

  return {
    fetchCalls: [],
    fetchImpl: null,
    fetch(...args) { this.fetchCalls.push(args); return this.fetchImpl(...args) },
    XMLHttpRequest: FakeXhr,
  }
}

// 可克隆的假 Response，记录 body 是否被脚本消费掉
function fakeResponse(payload, ok = true) {
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload)
  return {
    ok,
    consumed: false,
    clone() { return { text: () => Promise.resolve(text) } },
    text() { this.consumed = true; return Promise.resolve(text) },
  }
}

function runScript(env = {}) {
  const downloads = []
  const opened = []
  const noop = { appendChild() {} }

  const document = {
    readyState: 'complete',
    head: noop,
    documentElement: noop,
    body: { appendChild() {} },
    createElement: (tag) => elMock(tag),
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    ...env.document,
  }

  const pageWindow = env.pageWindow || makePageWindow()

  const context = {
    console,
    document,
    unsafeWindow: pageWindow,
    location: { pathname: env.pathname || '/' },
    window: { innerWidth: 1280, open: (url) => opened.push(url) },
    setTimeout,
    clearTimeout,
    GM_download: (opts) => { downloads.push(opts) },
    MutationObserver: function (cb) {
      this.cb = cb
      this.observe = () => {}
    },
  }
  context.globalThis = context

  vm.runInNewContext(scriptSource, context)
  return { api: context.__xVideoDownload, downloads, opened, pageWindow, document, context }
}

async function test(name, fn) {
  try {
    await fn()
    console.log(`PASS ${name}`)
  } catch (error) {
    console.error(`FAIL ${name}`)
    console.error(error.stack)
    process.exitCode = 1
  }
}

// 构造一组接近真实结构的 variants
function variantsFixture() {
  return [
    { bitrate: 632000, content_type: 'video/mp4', url: 'https://video.twimg.com/ext_tw_video/1/pu/vid/avc1/320x568/aaa.mp4?tag=12' },
    { content_type: 'application/x-mpegURL', url: 'https://video.twimg.com/ext_tw_video/1/pu/pl/bbb.m3u8?tag=12' },
    { bitrate: 2176000, content_type: 'video/mp4', url: 'https://video.twimg.com/ext_tw_video/1/pu/vid/avc1/720x1280/ccc.mp4?tag=12' },
    { bitrate: 950000, content_type: 'video/mp4', url: 'https://video.twimg.com/ext_tw_video/1/pu/vid/avc1/480x852/ddd.mp4?tag=12' },
  ]
}

// 一条推文在 GraphQL 响应里的典型嵌套
function tweetResult(id, opts = {}) {
  const media = {
    type: 'video',
    video_info: { variants: opts.variants || variantsFixture() },
  }
  if (opts.expandedUrl !== null) {
    media.expanded_url = opts.expandedUrl || `https://twitter.com/someone/status/${id}/video/1`
  }
  return {
    rest_id: id,
    core: { user_results: { result: { rest_id: '44196397', legacy: { screen_name: 'someone' } } } },
    legacy: {
      id_str: id,
      full_text: 'hello',
      extended_entities: { media: [media] },
    },
  }
}

function timelineResponse(results) {
  return {
    data: {
      threaded_conversation_with_injections_v2: {
        instructions: [{
          type: 'TimelineAddEntries',
          entries: results.map((r) => ({ content: { itemContent: { tweet_results: { result: r } } } })),
        }],
      },
    },
  }
}

// ---- 纯函数 ----

test('tweetIdFromUrl 从各种链接形式取推文 id', () => {
  const { api } = runScript()
  assert.equal(api.tweetIdFromUrl('https://twitter.com/a/status/1800000000000000001/video/1'), '1800000000000000001')
  assert.equal(api.tweetIdFromUrl('/elonmusk/status/123'), '123')
  assert.equal(api.tweetIdFromUrl('/home'), '')
  assert.equal(api.tweetIdFromUrl(''), '')
  assert.equal(api.tweetIdFromUrl(null), '')
})

test('resolutionFromUrl 解析直链里的分辨率', () => {
  const { api } = runScript()
  assert.deepEqual(api.resolutionFromUrl('https://video.twimg.com/x/vid/avc1/1280x720/a.mp4?tag=12'), { width: 1280, height: 720 })
  assert.equal(api.resolutionFromUrl('https://video.twimg.com/tweet_video/abc.mp4'), null)
})

test('normalizeVariants 过滤 m3u8 并按码率降序', () => {
  const { api } = runScript()
  const out = api.normalizeVariants(variantsFixture())
  assert.equal(out.length, 3, '应剔除 m3u8')
  assert.deepEqual(out.map((v) => v.bitrate), [2176000, 950000, 632000])
  assert.deepEqual(out.map((v) => v.label), ['720×1280', '480×852', '320×568'])
  assert.deepEqual(out.map((v) => v.height), [1280, 852, 568])
})

test('normalizeVariants 处理无码率无分辨率的 GIF 直链', () => {
  const { api } = runScript()
  const out = api.normalizeVariants([
    { content_type: 'video/mp4', url: 'https://video.twimg.com/tweet_video/abc.mp4' },
  ])
  assert.equal(out.length, 1)
  assert.equal(out[0].bitrate, 0)
  assert.equal(out[0].height, 0)
  assert.equal(out[0].label, '原始画质')
})

test('normalizeVariants 容忍空值与缺 url 的条目', () => {
  const { api } = runScript()
  assert.deepEqual(api.normalizeVariants(undefined), [])
  assert.deepEqual(api.normalizeVariants([null, { content_type: 'video/mp4' }]), [])
})

test('collectVideos 从时间线响应提取推文视频', () => {
  const { api } = runScript()
  const found = api.collectVideos(timelineResponse([tweetResult('1800000000000000001')]))
  assert.equal(found.length, 1)
  assert.equal(found[0].tweetId, '1800000000000000001')
  assert.equal(found[0].variants.length, 3)
  assert.ok(found[0].variants[0].url.includes('720x1280'))
})

test('collectVideos 用 expanded_url 归属引用推文的视频', () => {
  const { api } = runScript()
  // 外层推文 111 无视频，内嵌的被引用推文 222 有视频
  const outer = {
    rest_id: '111',
    legacy: { id_str: '111', full_text: 'quoting' },
    quoted_status_result: { result: tweetResult('222') },
  }
  const found = api.collectVideos(timelineResponse([outer]))
  assert.equal(found.length, 1)
  assert.equal(found[0].tweetId, '222', '视频应归到被引用推文而不是外层推文')
})

test('collectVideos 缺 expanded_url 时回退到上下文 id', () => {
  const { api } = runScript()
  const found = api.collectVideos(timelineResponse([tweetResult('333', { expandedUrl: null })]))
  assert.equal(found.length, 1)
  assert.equal(found[0].tweetId, '333')
})

test('collectVideos 跳过纯图片推文与无关 JSON', () => {
  const { api } = runScript()
  const photoOnly = {
    rest_id: '444',
    legacy: { id_str: '444', extended_entities: { media: [{ type: 'photo', media_url_https: 'https://pbs.twimg.com/a.jpg' }] } },
  }
  assert.deepEqual(api.collectVideos(timelineResponse([photoOnly])), [])
  assert.deepEqual(api.collectVideos({ errors: [{ message: 'oops' }] }), [])
  assert.deepEqual(api.collectVideos(null), [])
})

test('collectVideos 只有 m3u8 的推文不产出条目', () => {
  const { api } = runScript()
  const hlsOnly = tweetResult('555', {
    variants: [{ content_type: 'application/x-mpegURL', url: 'https://video.twimg.com/x/pl/a.m3u8' }],
  })
  assert.deepEqual(api.collectVideos(timelineResponse([hlsOnly])), [])
})

test('buildFileName 用作者、推文 id 与清晰度命名', () => {
  const { api } = runScript()
  assert.equal(api.buildFileName('elonmusk', '123', { height: 720 }), 'elonmusk-123-720p.mp4')
  assert.equal(api.buildFileName('elonmusk', '123', { height: 0 }), 'elonmusk-123.mp4')
})

test('isApiUrl 只认 X 自家接口', () => {
  const { api } = runScript()
  assert.ok(api.isApiUrl('https://x.com/i/api/graphql/abc/TweetDetail?variables=%7B%7D'))
  assert.ok(api.isApiUrl('https://api.twitter.com/1.1/statuses/show.json'))
  assert.ok(!api.isApiUrl('https://video.twimg.com/ext_tw_video/a.mp4'))
  assert.ok(!api.isApiUrl('https://abs.twimg.com/a.js'))
})

// ---- 缓存 ----

test('cacheVideos 保留清晰度更全的那份', () => {
  const { api } = runScript()
  api.cacheVideos([{ tweetId: '1', variants: [{ url: 'a' }] }])
  api.cacheVideos([{ tweetId: '1', variants: [{ url: 'a' }, { url: 'b' }] }])
  assert.equal(api.videoCache.get('1').length, 2)
  // 更少的那份不应覆盖
  api.cacheVideos([{ tweetId: '1', variants: [{ url: 'c' }] }])
  assert.equal(api.videoCache.get('1').length, 2)
})

test('cacheVideos 超出上限后按插入顺序淘汰最旧的', () => {
  const { api } = runScript()
  for (let i = 0; i < 520; i++) {
    api.cacheVideos([{ tweetId: String(i), variants: [{ url: 'u' + i }] }])
  }
  assert.equal(api.videoCache.size, 500)
  assert.equal(api.videoCache.has('0'), false, '最旧的应被淘汰')
  assert.equal(api.videoCache.has('519'), true)
})

// ---- 响应拦截 ----

test('fetch hook 解析 API 响应并写入缓存', async () => {
  const pageWindow = makePageWindow()
  const res = fakeResponse(timelineResponse([tweetResult('1800000000000000009')]))
  pageWindow.fetchImpl = () => Promise.resolve(res)

  const { api } = runScript({ pageWindow })
  const returned = await pageWindow.fetch('https://x.com/i/api/graphql/abc/HomeTimeline')

  // clone().text() 的 then 排在微任务队列里，让它跑完
  await new Promise((r) => setTimeout(r, 0))

  assert.equal(returned, res, '应原样返回响应对象')
  assert.equal(res.consumed, false, '不应消费掉页面要用的 body')
  assert.equal(api.videoCache.get('1800000000000000009').length, 3)
})

test('fetch hook 放行非 API 请求且不解析', async () => {
  const pageWindow = makePageWindow()
  const res = fakeResponse(timelineResponse([tweetResult('777')]))
  pageWindow.fetchImpl = () => Promise.resolve(res)

  const { api } = runScript({ pageWindow })
  await pageWindow.fetch('https://abs.twimg.com/responsive-web/main.js')
  await new Promise((r) => setTimeout(r, 0))

  assert.equal(api.videoCache.size, 0)
})

test('fetch hook 遇到失败响应不解析', async () => {
  const pageWindow = makePageWindow()
  pageWindow.fetchImpl = () => Promise.resolve(fakeResponse(timelineResponse([tweetResult('888')]), false))

  const { api } = runScript({ pageWindow })
  await pageWindow.fetch('https://x.com/i/api/graphql/abc/HomeTimeline')
  await new Promise((r) => setTimeout(r, 0))

  assert.equal(api.videoCache.size, 0)
})

test('fetch hook 不吞掉原始 fetch 的 reject', async () => {
  const pageWindow = makePageWindow()
  pageWindow.fetchImpl = () => Promise.reject(new Error('network down'))

  runScript({ pageWindow })
  await assert.rejects(
    () => pageWindow.fetch('https://x.com/i/api/graphql/abc/HomeTimeline'),
    /network down/,
  )
})

test('XHR hook 解析 API 响应并写入缓存', () => {
  const pageWindow = makePageWindow()
  const { api } = runScript({ pageWindow })

  const xhr = new pageWindow.XMLHttpRequest()
  xhr.open('GET', 'https://x.com/i/api/graphql/abc/TweetDetail')
  xhr.responseType = ''
  xhr.responseText = JSON.stringify(timelineResponse([tweetResult('999')]))
  xhr.send()
  xhr.fireLoad()

  assert.equal(api.videoCache.get('999').length, 3)
  assert.deepEqual(xhr._openedWith, ['GET', 'https://x.com/i/api/graphql/abc/TweetDetail'], '应转发给原始 open')
  assert.equal(xhr._sent, true, '应转发给原始 send')
})

test('XHR hook 对 blob 响应不抛错', () => {
  const pageWindow = makePageWindow()
  const { api } = runScript({ pageWindow })

  const xhr = new pageWindow.XMLHttpRequest()
  xhr.open('GET', 'https://x.com/i/api/graphql/abc/TweetDetail')
  xhr.responseType = 'blob'
  Object.defineProperty(xhr, 'responseText', {
    get() { throw new Error('InvalidStateError') },
  })
  xhr.send()
  assert.doesNotThrow(() => xhr.fireLoad())
  assert.equal(api.videoCache.size, 0)
})

test('XHR hook 复用实例时不重复注册 load 监听', () => {
  const pageWindow = makePageWindow()
  runScript({ pageWindow })

  const xhr = new pageWindow.XMLHttpRequest()
  xhr.open('GET', 'https://x.com/i/api/graphql/abc/TweetDetail')
  xhr.responseType = ''
  xhr.responseText = JSON.stringify(timelineResponse([tweetResult('1010')]))
  xhr.send()
  xhr.send()

  assert.equal((xhr._listeners.load || []).length, 1)
})
