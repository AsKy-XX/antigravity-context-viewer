'use strict';

process.noAsar = true;
process.env.AG_METER_TEST_MODE = '1';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const ROOT_DIR = path.resolve(__dirname, '..');
const { auditUiThemeTokens, auditUiThemeDiff } = require(
  path.join(ROOT_DIR, 'scripts', 'check-ui-theme-tokens.js')
);
const { openTestBrowser } = require('./isolated-browser');

function readRepoFile(rel) {
  return fs.readFileSync(path.join(ROOT_DIR, rel), 'utf8');
}

function makeTempDir(prefix) {
  const base = os.tmpdir();
  fs.mkdirSync(base, { recursive: true });
  return fs.mkdtempSync(path.join(base, prefix));
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function buildValidPngBuffer(width, height, rgba) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const stride = 1 + width * 4;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const rowOff = y * stride;
    raw[rowOff] = 0;
    for (let x = 0; x < width; x += 1) {
      const pxOff = rowOff + 1 + x * 4;
      raw[pxOff] = rgba[0];
      raw[pxOff + 1] = rgba[1];
      raw[pxOff + 2] = rgba[2];
      raw[pxOff + 3] = rgba[3];
    }
  }
  const idat = zlib.deflateSync(raw);
  return Buffer.concat([
    sig,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', idat),
    makePngChunk('IEND', Buffer.alloc(0))
  ]);
}

test('Issue660-0: Lexical comment, Object.hasOwn, and UI theme-token hygiene gates pass cleanly', () => {
  const w56Src = readRepoFile('tests/meter-w56-trace-requests-collab-collapse.test.js');
  const scannerBody = w56Src.slice(
    w56Src.indexOf('function scanOrdinaryCommentsLexical(src)'),
    w56Src.indexOf('function paethPredictor(')
  );
  const scanFn = new Function(`${scannerBody}; return scanOrdinaryCommentsLexical;`)();

  const targets = [
    'src/renderer/media-lightbox.js',
    'tests/meter-issue660-remote-control-media-preview.test.js'
  ];

  for (const rel of targets) {
    const code = readRepoFile(rel);
    const hits = scanFn(code).filter((h) => h && h.kind !== 'string_css');
    assert.deepEqual(
      hits,
      [],
      `Unexpected ordinary JS comments in ${rel}: ${JSON.stringify(hits.slice(0, 5))}`
    );
    assert.equal(
      /\bObject\.prototype\.hasOwnProperty\.call\b|\.hasOwnProperty\(/.test(code),
      false,
      `Legacy hasOwnProperty found in ${rel}`
    );
  }

  const themeReport = auditUiThemeTokens({ rootDir: ROOT_DIR, checkDocs: true });
  assert.equal(
    themeReport.ok,
    true,
    `UI theme token audit failed: ${JSON.stringify(themeReport.violations)}`
  );

  const diffReport = auditUiThemeDiff({ rootDir: ROOT_DIR, diffBase: 'HEAD' });
  assert.equal(
    diffReport.ok,
    true,
    `UI theme diff audit failed: ${JSON.stringify(diffReport.violations)}`
  );
});

test(
  'Issue660-1: Real Chromium Linux viewer proxies paired Windows Remote Control images via chunked ReadFile, reuses cache, and navigates ReadDir siblings',
  { timeout: 45000 },
  async (t) => {
    const homeDir = makeTempDir('acv-issue660-1-');
    t.after(() => {
      try {
        fs.rmSync(homeDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 80 });
      } catch {}
    });

    const page = await openTestBrowser(t, homeDir);
    if (!page) return;
    const { evaluate, waitFor, click } = page;

    const mediaSrc = readRepoFile('src/renderer/media-lightbox.js');
    await evaluate(mediaSrc);

    const png1 = buildValidPngBuffer(24, 16, [48, 132, 245, 255]);
    const png2 = buildValidPngBuffer(32, 20, [24, 188, 132, 255]);
    assert.ok(png1.length > 40, 'png1 must exceed 17 bytes to split cleanly across 2 chunks');
    const chunk1Bytes = png1.subarray(0, 17);
    const chunk2Bytes = png1.subarray(17);
    assert.equal(chunk1Bytes.length, 17);
    assert.equal(chunk1Bytes.length % 3, 2);

    const fixtureData = {
      cid: 'rc~winpc01~9b9ea20e-a1cb-4e6c-932d-78a577c77130',
      encodedPath: '/cascade/rc%7Ewinpc01%7E9b9ea20e-a1cb-4e6c-932d-78a577c77130',
      queryPath: '/?conversationId=rc%7Ewinpc01%7E9b9ea20e-a1cb-4e6c-932d-78a577c77130',
      uri1: 'file:///C:/Users/Alice/Pictures/arch%20diagram.png',
      uri2: 'file:///C:/Users/Alice/Pictures/benchmark.png',
      dirUri: 'file:///C:/Users/Alice/Pictures',
      csrfToken: 'csrf-rc-issue660-token',
      chunk1B64: chunk1Bytes.toString('base64'),
      chunk2UrlSafeB64: chunk2Bytes
        .toString('base64')
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, ''),
      png2B64: png2.toString('base64'),
      png1Len: png1.length,
      png2Len: png2.length
    };

    const helperCheck = await evaluate(`(() => {
      const fx = ${JSON.stringify(fixtureData)};
      Object.defineProperty(navigator, 'platform', {
        value: 'Linux x86_64',
        configurable: true
      });
      history.replaceState(null, '', fx.queryPath);
      const fromQuery = AGMediaLightbox.extractConversationIdFromDomOrUrl(document.body);
      history.replaceState(null, '', fx.encodedPath);
      const fromEncodedPath = AGMediaLightbox.extractConversationIdFromDomOrUrl(document.body);

      const uriChecks = {
        fromEncodedFileUri: AGMediaLightbox.toLanguageServerFileUri(fx.uri1),
        fromWinPath: AGMediaLightbox.toLanguageServerFileUri('C:\\\\Users\\\\Alice\\\\Pictures\\\\arch diagram #1?v=2.png'),
        fromUncPath: AGMediaLightbox.toLanguageServerFileUri('\\\\\\\\winbox\\\\share\\\\sub dir\\\\a.png'),
        fromPosixPath: AGMediaLightbox.toLanguageServerFileUri('/home/alice/my pics/shot.png'),
        parentDir: AGMediaLightbox.getParentDirFileUri(fx.uri1),
        basename: AGMediaLightbox.getDecodedBasename(fx.uri1),
        crossOsWinOnLinux: AGMediaLightbox.isCrossOsPathForViewer(fx.uri1),
        isRcCid: AGMediaLightbox.isRemoteControlConversationId(fx.cid)
      };

      window.__APP_CONFIG__ = { csrfToken: fx.csrfToken };
      window.__rpcLog = { readFile: [], readDir: [], localReadCalls: 0, localSiblingCalls: 0 };

      const origFetch = window.fetch.bind(window);
      window.fetch = async (url, init = {}) => {
        const u = String(url || '');
        const headers = init.headers || {};
        if (u.endsWith('/exa.language_server_pb.LanguageServerService/ReadFile')) {
          const body = JSON.parse(String(init.body || '{}'));
          window.__rpcLog.readFile.push({
            url: u,
            uri: body.uri,
            conversationId: body.conversationId,
            userInitiated: body.userInitiated,
            offset: body.offset || '0',
            contentType: headers['Content-Type'] || '',
            connectVersion: headers['Connect-Protocol-Version'] || '',
            csrf: headers['x-codeium-csrf-token'] || ''
          });
          if (body.uri === fx.uri1) {
            const off = Number(body.offset || 0);
            if (off === 0) {
              return new Response(
                JSON.stringify({ content: fx.chunk1B64, language: 'LANGUAGE_UNSPECIFIED', truncated: true }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
              );
            }
            if (off === 17) {
              return new Response(
                JSON.stringify({ content: fx.chunk2UrlSafeB64, language: 'LANGUAGE_UNSPECIFIED', truncated: false }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
              );
            }
          }
          if (body.uri === fx.uri2) {
            return new Response(
              JSON.stringify({ content: fx.png2B64, language: 'LANGUAGE_UNSPECIFIED', truncated: false }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          return new Response(JSON.stringify({ code: 'not_found' }), { status: 404 });
        }
        if (u.endsWith('/exa.language_server_pb.LanguageServerService/ReadDir')) {
          const body = JSON.parse(String(init.body || '{}'));
          window.__rpcLog.readDir.push({
            url: u,
            uri: body.uri,
            conversationId: body.conversationId,
            userInitiated: body.userInitiated,
            csrf: headers['x-codeium-csrf-token'] || ''
          });
          if (body.uri === fx.dirUri) {
            return new Response(
              JSON.stringify({
                entries: [
                  { uri: fx.uri2, fileType: 'FILE_TYPE_FILE' },
                  { uri: fx.dirUri + '/nested-folder', fileType: 'FILE_TYPE_DIRECTORY' },
                  { uri: fx.dirUri + '/notes.txt', fileType: 'FILE_TYPE_FILE' },
                  { uri: fx.uri1, fileType: 'FILE_TYPE_FILE' }
                ]
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          return new Response(JSON.stringify({ entries: [] }), { status: 404 });
        }
        return origFetch(url, init);
      };

      document.body.innerHTML = ''
        + '<div data-testid="conversation-view">'
        + '  <main data-testid="agent-response" style="width:720px;">'
        + '    <p id="rc-img-row">'
        + '      <a id="rc-a1" href="' + fx.uri1 + '">arch diagram.png</a> '
        + '      <a id="rc-a2" href="' + fx.uri2 + '">benchmark.png</a>'
        + '    </p>'
        + '  </main>'
        + '</div>';

      window.__viewer660 = AGMediaLightbox.createMediaLightbox({
        t: (k) => {
          const map = {
            'media.gallery': '本地图片',
            'media.preview': '预览',
            'media.unavailable': '暂时无法预览或完成操作',
            'media.unsupported': '暂不支持预览该格式',
            'media.previous': '上一张',
            'media.next': '下一张',
            'common.close': '关闭',
            'common.loading': '加载中'
          };
          return map[k] || k;
        },
        mode: 'expanded',
        readMedia: async () => {
          window.__rpcLog.localReadCalls += 1;
          return { ok: false, reason: 'invalid_path' };
        },
        listSiblings: async () => {
          window.__rpcLog.localSiblingCalls += 1;
          return { ok: false, reason: 'invalid_path' };
        },
        revealFile: async () => ({ ok: true })
      });
      window.__viewer660.start();

      window.__galSr = () => document.querySelector('[data-ag-media-gallery]')?.shadowRoot || null;
      window.__lbSr = () => document.querySelector('[data-ag-media-lightbox]')?.shadowRoot || null;
      return { fromQuery, fromEncodedPath, uriChecks };
    })()`);

    assert.equal(helperCheck.fromQuery, fixtureData.cid);
    assert.equal(helperCheck.fromEncodedPath, fixtureData.cid);
    assert.equal(helperCheck.uriChecks.fromEncodedFileUri, fixtureData.uri1);
    assert.equal(
      helperCheck.uriChecks.fromWinPath,
      'file:///C:/Users/Alice/Pictures/arch%20diagram%20%231%3Fv=2.png'
    );
    assert.equal(helperCheck.uriChecks.fromUncPath, 'file://winbox/share/sub%20dir/a.png');
    assert.equal(helperCheck.uriChecks.fromPosixPath, 'file:///home/alice/my%20pics/shot.png');
    assert.equal(helperCheck.uriChecks.parentDir, fixtureData.dirUri);
    assert.equal(helperCheck.uriChecks.basename, 'arch diagram.png');
    assert.equal(helperCheck.uriChecks.crossOsWinOnLinux, true);
    assert.equal(helperCheck.uriChecks.isRcCid, true);

    await waitFor(
      '(() => { const imgs = Array.from(window.__galSr()?.querySelectorAll("img") || []); return imgs.length === 2 && imgs.every(i => i.naturalWidth > 0); })()'
    );

    const gallerySnap = await evaluate(`(() => {
      const sr = window.__galSr();
      const imgs = Array.from(sr.querySelectorAll('img')).map((img) => ({
        w: img.naturalWidth,
        h: img.naturalHeight,
        srcPrefix: (img.getAttribute('src') || '').slice(0, 22)
      }));
      const text = sr.textContent || '';
      const img1Reads = window.__rpcLog.readFile.filter((r) => r.uri === ${JSON.stringify(fixtureData.uri1)});
      const img2Reads = window.__rpcLog.readFile.filter((r) => r.uri === ${JSON.stringify(fixtureData.uri2)});
      return {
        imgs,
        hasFailureText: text.includes('暂时无法预览或完成操作'),
        img1ReadCount: img1Reads.length,
        img1Offsets: img1Reads.map((r) => r.offset),
        img1Headers: img1Reads[0]
          ? {
              cid: img1Reads[0].conversationId,
              userInitiated: img1Reads[0].userInitiated,
              contentType: img1Reads[0].contentType,
              connectVersion: img1Reads[0].connectVersion,
              csrf: img1Reads[0].csrf
            }
          : null,
        img2ReadCount: img2Reads.length,
        localReadCalls: window.__rpcLog.localReadCalls
      };
    })()`);

    assert.deepEqual(gallerySnap.imgs, [
      { w: 24, h: 16, srcPrefix: 'data:image/png;base64,' },
      { w: 32, h: 20, srcPrefix: 'data:image/png;base64,' }
    ]);
    assert.equal(gallerySnap.hasFailureText, false);
    assert.equal(gallerySnap.img1ReadCount, 2);
    assert.deepEqual(gallerySnap.img1Offsets, ['0', '17']);
    assert.deepEqual(gallerySnap.img1Headers, {
      cid: fixtureData.cid,
      userInitiated: true,
      contentType: 'application/json',
      connectVersion: '1',
      csrf: fixtureData.csrfToken
    });
    assert.equal(gallerySnap.img2ReadCount, 1);
    assert.equal(gallerySnap.localReadCalls, 0);

    await click('window.__galSr().querySelectorAll("button.ag-gal-card")[0]');
    await waitFor(
      'window.__lbSr()?.querySelector("dialog[open] [data-stage] img")?.naturalWidth === 24 && window.__lbSr()?.querySelector("[data-progress]")?.textContent === "1 / 2"'
    );

    const lb1Snap = await evaluate(`(() => {
      const sr = window.__lbSr();
      const img = sr.querySelector('[data-stage] img');
      const external = sr.querySelector('.external');
      const filmItems = Array.from(sr.querySelectorAll('[data-film-index]')).map((el) => el.title);
      const img1ReadsAfterOpen = window.__rpcLog.readFile.filter((r) => r.uri === ${JSON.stringify(fixtureData.uri1)}).length;
      return {
        w: img?.naturalWidth || 0,
        h: img?.naturalHeight || 0,
        progress: sr.querySelector('[data-progress]')?.textContent || '',
        filmItems,
        externalHidden: Boolean(external?.hidden),
        img1ReadsAfterOpen,
        readDirCalls: window.__rpcLog.readDir,
        hasFailureText: (sr.textContent || '').includes('暂时无法预览或完成操作')
      };
    })()`);

    assert.equal(lb1Snap.w, 24);
    assert.equal(lb1Snap.h, 16);
    assert.equal(lb1Snap.progress, '1 / 2');
    assert.deepEqual(lb1Snap.filmItems, ['arch diagram.png', 'benchmark.png']);
    assert.equal(lb1Snap.externalHidden, true);
    assert.equal(lb1Snap.img1ReadsAfterOpen, 2);
    assert.equal(lb1Snap.readDirCalls.length, 1);
    assert.equal(lb1Snap.readDirCalls[0].uri, fixtureData.dirUri);
    assert.equal(lb1Snap.readDirCalls[0].conversationId, fixtureData.cid);
    assert.equal(lb1Snap.readDirCalls[0].userInitiated, true);
    assert.equal(lb1Snap.readDirCalls[0].csrf, fixtureData.csrfToken);
    assert.equal(lb1Snap.hasFailureText, false);

    await click('window.__lbSr().querySelector("[data-action=\\"next\\"]")');
    await waitFor(
      'window.__lbSr()?.querySelector("dialog[open] [data-stage] img")?.naturalWidth === 32 && window.__lbSr()?.querySelector("[data-progress]")?.textContent === "2 / 2"'
    );

    const lb2Snap = await evaluate(`(() => {
      const sr = window.__lbSr();
      const img = sr.querySelector('[data-stage] img');
      const w = img?.naturalWidth || 0;
      const h = img?.naturalHeight || 0;
      const progress = sr.querySelector('[data-progress]')?.textContent || '';
      const img2ReadsAfterNav = window.__rpcLog.readFile.filter((r) => r.uri === ${JSON.stringify(fixtureData.uri2)}).length;
      window.__viewer660.dispose();
      return {
        w,
        h,
        progress,
        img2ReadsAfterNav
      };
    })()`);

    assert.equal(lb2Snap.w, 32);
    assert.equal(lb2Snap.h, 20);
    assert.equal(lb2Snap.progress, '2 / 2');
    assert.equal(lb2Snap.img2ReadsAfterNav, 1);
  }
);

test(
  'Issue660-2: Real Chromium rejects XSS SVG payloads from ReadFile and passes remote video links through without preventDefault or lightbox',
  { timeout: 45000 },
  async (t) => {
    const homeDir = makeTempDir('acv-issue660-2-');
    t.after(() => {
      try {
        fs.rmSync(homeDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 80 });
      } catch {}
    });

    const page = await openTestBrowser(t, homeDir);
    if (!page) return;
    const { evaluate, waitFor, click } = page;

    const mediaSrc = readRepoFile('src/renderer/media-lightbox.js');
    await evaluate(mediaSrc);

    const svgScriptPayload = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg"><script>window.__xss660=1</script><rect width="12" height="12"/></svg>',
      'utf8'
    ).toString('base64');
    const svgOnloadPayload = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" onload="window.__xss660=2"><rect width="12" height="12"/></svg>',
      'utf8'
    ).toString('base64');

    const fixture = {
      cid: 'rc~winpc01~9b9ea20e-a1cb-4e6c-932d-78a577c77130',
      cidOther: 'rc~winpc02~11111111-2222-4333-8444-555555555555',
      svgScriptUri: 'file:///C:/Users/Alice/Pictures/evil-script.svg',
      svgOnloadUri: 'file:///C:/Users/Alice/Pictures/evil-onload.svg',
      badMagicUri: 'file:///C:/Users/Alice/Pictures/fake.png',
      infiniteChunkUri: 'file:///C:/Users/Alice/Pictures/too-many-chunks.png',
      videoUri: 'file:///C:/Users/Alice/Videos/capture.mp4',
      svgScriptPayload,
      svgOnloadPayload,
      badMagicPayload: Buffer.from('not-a-real-png-binary-payload', 'utf8').toString('base64'),
      tinyChunkPayload: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString(
        'base64'
      )
    };

    const directResults = await evaluate(`(async () => {
      const fx = ${JSON.stringify(fixture)};
      history.replaceState(null, '', '/cascade/' + encodeURIComponent(fx.cid));
      window.__secLog = { readFileUris: [] };
      window.__videoClickProbe = null;

      window.fetch = async (url, init = {}) => {
        const u = String(url || '');
        if (u.endsWith('/exa.language_server_pb.LanguageServerService/ReadFile')) {
          const body = JSON.parse(String(init.body || '{}'));
          window.__secLog.readFileUris.push(body.uri);
          if (body.uri === fx.svgScriptUri) {
            return new Response(JSON.stringify({ content: fx.svgScriptPayload, truncated: false }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' }
            });
          }
          if (body.uri === fx.svgOnloadUri) {
            return new Response(JSON.stringify({ content: fx.svgOnloadPayload, truncated: false }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' }
            });
          }
          if (body.uri === fx.badMagicUri) {
            return new Response(JSON.stringify({ content: fx.badMagicPayload, truncated: false }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' }
            });
          }
          if (body.uri === fx.infiniteChunkUri) {
            return new Response(JSON.stringify({ content: fx.tinyChunkPayload, truncated: true }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' }
            });
          }
          return new Response(JSON.stringify({ code: 'not_found' }), { status: 404 });
        }
        return new Response(JSON.stringify({ entries: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      };

      const directScript = await AGMediaLightbox.readRemoteImageViaLanguageServer(fx.svgScriptUri, fx.cid);
      const directOnload = await AGMediaLightbox.readRemoteImageViaLanguageServer(fx.svgOnloadUri, fx.cid);
      const directBadMagic = await AGMediaLightbox.readRemoteImageViaLanguageServer(fx.badMagicUri, fx.cid);
      const directTooManyChunks = await AGMediaLightbox.readRemoteImageViaLanguageServer(fx.infiniteChunkUri, fx.cid);
      const directVideoReject = await AGMediaLightbox.readRemoteImageViaLanguageServer(fx.videoUri, fx.cid);

      document.body.innerHTML = ''
        + '<div data-testid="conversation-view" data-conversation-id="' + fx.cid + '">'
        + '  <main data-testid="agent-response" style="width:720px;">'
        + '    <p id="p-svg">'
        + '      <a id="a-svg-script" href="' + fx.svgScriptUri + '">evil-script.svg</a> '
        + '      <a id="a-svg-onload" href="' + fx.svgOnloadUri + '">evil-onload.svg</a>'
        + '    </p>'
        + '    <p id="p-video">'
        + '      <a id="a-remote-video" href="' + fx.videoUri + '">capture.mp4</a>'
        + '    </p>'
        + '  </main>'
        + '</div>';

      const vidLink = document.getElementById('a-remote-video');
      vidLink.addEventListener('click', (ev) => {
        window.__videoClickProbe = {
          called: true,
          defaultPreventedBeforeNative: ev.defaultPrevented
        };
        ev.preventDefault();
      });

      window.__viewerSec = AGMediaLightbox.createMediaLightbox({
        t: (k) => (k === 'media.unsupported' ? '不支持预览' : k),
        mode: 'expanded',
        readMedia: async () => ({ ok: false, reason: 'invalid_path' }),
        listSiblings: async () => ({ ok: false, reason: 'invalid_path' })
      });
      window.__viewerSec.start();

      return { directScript, directOnload, directBadMagic, directTooManyChunks, directVideoReject };
    })()`);

    assert.equal(directResults.directScript.ok, false);
    assert.equal(directResults.directScript.reason, 'unsupported_type');
    assert.equal(directResults.directOnload.ok, false);
    assert.equal(directResults.directOnload.reason, 'unsupported_type');
    assert.equal(directResults.directBadMagic.ok, false);
    assert.equal(directResults.directBadMagic.reason, 'unsupported_type');
    assert.equal(directResults.directTooManyChunks.ok, false);
    assert.equal(directResults.directTooManyChunks.reason, 'too_large');
    assert.equal(directResults.directVideoReject.ok, false);
    assert.equal(directResults.directVideoReject.reason, 'unsupported_type');

    await waitFor(
      '(() => { const gal = document.querySelector("#p-svg + [data-ag-media-gallery]")?.shadowRoot; const caps = Array.from(gal?.querySelectorAll(".ag-gal-meta small") || []); return caps.length === 2 && caps.every(c => c.textContent === "不支持预览"); })()'
    );

    const svgGalleryCheck = await evaluate(`(() => {
      const svgGal = document.querySelector('#p-svg + [data-ag-media-gallery]')?.shadowRoot || null;
      const vidGal = document.querySelector('#p-video + [data-ag-media-gallery]');
      const imgs = Array.from(svgGal?.querySelectorAll('img') || []);
      return {
        imgCount: imgs.length,
        mountedSrcs: imgs.map((img) => img.getAttribute('src')),
        videoGalleryMounted: Boolean(vidGal),
        xssGlobal: window.__xss660 ?? null
      };
    })()`);

    assert.equal(svgGalleryCheck.imgCount, 2);
    assert.deepEqual(svgGalleryCheck.mountedSrcs, [null, null]);
    assert.equal(svgGalleryCheck.videoGalleryMounted, false);
    assert.equal(svgGalleryCheck.xssGlobal, null);

    await click(
      'document.querySelector("#p-svg + [data-ag-media-gallery]").shadowRoot.querySelectorAll("button.ag-gal-card")[0]'
    );
    await waitFor(
      'document.querySelector("[data-ag-media-lightbox]")?.shadowRoot?.querySelector("[data-fallback]")'
    );

    const svgLightboxCheck = await evaluate(`(() => {
      const lbSr = document.querySelector('[data-ag-media-lightbox]')?.shadowRoot || null;
      const stageImg = lbSr?.querySelector('[data-stage] img') || null;
      const fallbackText = lbSr?.querySelector('[data-fallback]')?.textContent || '';
      lbSr?.querySelector('[data-action="close"]')?.click();
      return {
        stageImgMounted: Boolean(stageImg),
        fallbackText,
        xssGlobal: window.__xss660 ?? null
      };
    })()`);

    assert.equal(svgLightboxCheck.stageImgMounted, false);
    assert.match(svgLightboxCheck.fallbackText, /不支持预览/);
    assert.equal(svgLightboxCheck.xssGlobal, null);

    await waitFor('!document.querySelector("[data-ag-media-lightbox]")');
    await click('document.getElementById("a-remote-video")');
    await waitFor('window.__videoClickProbe?.called === true');

    const videoCheck = await evaluate(`(() => {
      const lightboxOpened = Boolean(document.querySelector('[data-ag-media-lightbox]'));
      const readVideoCalls = window.__secLog.readFileUris.filter((u) => u.endsWith('.mp4')).length;
      window.__viewerSec.dispose();
      return {
        probe: window.__videoClickProbe,
        lightboxOpened,
        readVideoCalls
      };
    })()`);

    assert.equal(videoCheck.probe.called, true);
    assert.equal(videoCheck.probe.defaultPreventedBeforeNative, false);
    assert.equal(videoCheck.lightboxOpened, false);
    assert.equal(videoCheck.readVideoCalls, 0);
  }
);
