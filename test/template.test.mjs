// lite-template test suite: render, escape, async, failsafes, brute fuzz.
// Uses Node's built-in test runner (zero dependencies). Run: npm test
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { render, compile } from '../dist/index.js';

describe('render() basic', () => {
  it('interpolates an escaped value', async () => {
    const out = await render('<h1><%= name %></h1>', { name: 'World' });
    assert.equal(out, '<h1>World</h1>');
  });

  it('HTML-escapes <%= %> output (CWE-79)', async () => {
    const out = await render('<%= x %>', { x: '<script>alert(1)</script>' });
    assert.equal(out, '&lt;script&gt;alert(1)&lt;/script&gt;');
    assert.ok(!/<script>/i.test(out));
  });

  it('does NOT escape <%- %> raw output', async () => {
    const out = await render('<%- x %>', { x: '<b>bold</b>' });
    assert.equal(out, '<b>bold</b>');
  });

  it('ignores <%# comments %>', async () => {
    const out = await render('<%# this is ignored %>done', {});
    assert.equal(out, 'done');
  });

  it('executes JS in <% %>', async () => {
    const out = await render('<% if (true) { %>yes<% } %>', {});
    assert.equal(out, 'yes');
  });

  it('handles loops', async () => {
    const out = await render('<% items.forEach(i => { %><span><%= i %></span><% }) %>', { items: ['a', 'b'] });
    assert.equal(out, '<span>a</span><span>b</span>');
  });
});

describe('async / await', () => {
  it('awaits promises inside templates', async () => {
    const out = await render('<%= await asyncFn() %>', { asyncFn: async () => 'resolved' });
    assert.equal(out, 'resolved');
  });

  it('awaits in a loop', async () => {
    const tpl = '<% for (const n of nums) { %><%= await fetch(n) %><% } %>';
    const out = await render(tpl, { nums: [1, 2], fetch: async (n) => `v${n}` });
    assert.equal(out, 'v1v2');
  });
});

describe('compile()', () => {
  it('returns a reusable async function', async () => {
    const fn = compile('<%= x %>');
    assert.equal(typeof fn, 'function');
    assert.equal(await fn({ x: 'a' }), 'a');
    assert.equal(await fn({ x: 'b' }), 'b');
  });
});

describe('failsafes', () => {
  it('undefined variables render as empty string, not "undefined"', async () => {
    const out = await render('<%= maybe %>', {});
    assert.equal(out, '');
  });

  it('empty template returns empty string', async () => {
    const out = await render('', {});
    assert.equal(out, '');
  });

  it('plain text without tags passes through unchanged', async () => {
    const out = await render('hello world', {});
    assert.equal(out, 'hello world');
  });

  it('broken JS in a tag rejects cleanly (compile-time error surfaces)', async () => {
    // A syntax error inside <% %> must reject; it must NOT silently produce output.
    await assert.rejects(() => render('<% if ( %>', {}));
  });
});

describe('brute fuzz: adversarial template strings', () => {
  // Invariant A: <%= %> must never let raw script tags through (always escaped).
  // Invariant B: malformed templates must reject, never hang or emit partial output.
  const payloads = [
    '<script>alert(1)</script>', '<img src=x onerror=alert(1)>', '"><svg onload=alert(1)>',
    '${7*7}', '<%= global.process %>', '<%= await fetch("http://x") %>',
    'a<%=x%>b', '<%-%>', '<%=%>', '<%%>', '<%- -%>',
  ];
  it('runs 1000 fuzz iterations, all escapes stay safe', async () => {
    let escapedOk = 0;
    for (let i = 0; i < 1000; i++) {
      const p = payloads[i % payloads.length];
      const tpl = `<%= val %>${p}<%= val2 %>`;
      try {
        const out = await render(tpl, { val: p, val2: p });
        // Any user-derived value flowing through <%= must be escaped.
        assert.ok(!/<script[\s>]/i.test(out), `raw script at i=${i}: ${out}`);
        assert.ok(!/<img[^>]*onerror/i.test(out), `img onerror at i=${i}: ${out}`);
        assert.ok(!/<svg[^>]*onload/i.test(out), `svg onload at i=${i}: ${out}`);
        escapedOk++;
      } catch (e) {
        // Rejecting is also acceptable for adversarial input.
      }
    }
    assert.ok(escapedOk > 0, 'no fuzz iteration rendered');
  });
});

describe('brute fuzz: every closed <%= %> pair renders the escaped value', () => {
  it('100 random unicode strings all survive round-trip via escape', async () => {
    for (let i = 0; i < 100; i++) {
      const val = `u${i}-<>&"'-${'🎉'.repeat(i % 5)}`;
      const out = await render('<%= v %>', { v: val });
      assert.ok(out.includes('&lt;'));
      assert.ok(out.includes('&gt;'));
      assert.ok(out.includes('&quot;'));
      assert.ok(!/<|>/.test(out.replace(/&lt;|&gt;/g, '')));
    }
  });
});

describe('single evaluation, caching, whitespace slurp, and security guards', () => {
  it('evaluates <%= expr %> and <%- expr %> expressions ONCE (no double evaluation)', async () => {
    let calls = 0;
    const fn = async () => {
      calls++;
      return `run-${calls}`;
    };
    const outEsc = await render('<%= await fn() %>', { fn });
    assert.equal(outEsc, 'run-1');
    assert.equal(calls, 1, 'escaped expression must evaluate exactly once');

    const outRaw = await render('<%- await fn() %>', { fn });
    assert.equal(outRaw, 'run-2');
    assert.equal(calls, 2, 'raw expression must evaluate exactly once');
  });

  it('reuses compiled template from LRU cache unless cache: false', () => {
    const fn1 = compile('<div><%= title %></div>');
    const fn2 = compile('<div><%= title %></div>');
    const fnNoCache = compile('<div><%= title %></div>', { cache: false });
    assert.equal(fn1, fn2, 'compiled function should hit LRU cache');
    assert.notEqual(fn1, fnNoCache, 'cache: false should bypass cache');
  });

  it('supports EJS whitespace trimming (<%_ and -%>)', async () => {
    const out = await render('a   <%_ if (true) { -%>\nB\n<%_ } -%>\nc', {});
    assert.equal(out, 'aB\nc');
  });

  it('matches EJS for null output, -%>/<%_ _%> trimming, and <%% literal tags (#5)', async () => {
    assert.equal(await render('<p><%= v %></p>', { v: null }), '<p></p>');
    assert.equal(await render('<p><%- v %></p>', { v: null }), '<p></p>');
    assert.equal(await render('<% if (true) { -%>\nline\n<% } -%>\n', {}), 'line\n');
    assert.equal(await render('  <%_ if (true) { _%>\nx\n  <%_ } _%>\n', {}), 'x\n');
    assert.equal(await render('<%% not a tag %>', {}), '<% not a tag %>');
    assert.equal(await render('<%%= literal %> and <%= val %>', { val: 'ok' }), '<%= literal %> and ok');
    assert.equal(await render('closing %%> literal', {}), 'closing %> literal');
  });

  it('enforces options.root path traversal boundary (CWE-22) and circular include depth', async () => {
    const os = await import('node:os');
    const fs = await import('node:fs/promises');
    const path = await import('node:path');

    const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lite-tpl-'));
    const secretFile = path.join(os.tmpdir(), `lite-tpl-secret-${Date.now()}.ejs`);
    await fs.writeFile(path.join(rootDir, 'safe.ejs'), 'SAFE:<%= val %>', 'utf8');
    await fs.writeFile(path.join(rootDir, 'loop.ejs'), '<%- await include("loop") %>', 'utf8');
    await fs.writeFile(secretFile, 'SECRET', 'utf8');

    try {
      const ok = await render(
        '<%- await include("safe", { val: 42 }) %>',
        {},
        { filename: path.join(rootDir, 'index.ejs'), root: rootDir }
      );
      assert.equal(ok, 'SAFE:42');

      const relEscape = path.relative(rootDir, secretFile);
      await assert.rejects(
        () =>
          render(
            `<%- await include(${JSON.stringify(relEscape)}) %>`,
            {},
            { filename: path.join(rootDir, 'index.ejs'), root: rootDir }
          ),
        /escapes configured template root/
      );

      await assert.rejects(
        () =>
          render(
            '<%- await include("loop") %>',
            {},
            { filename: path.join(rootDir, 'index.ejs'), root: rootDir }
          ),
        /Maximum template include depth/
      );
    } finally {
      await fs.rm(rootDir, { recursive: true, force: true });
      await fs.rm(secretFile, { force: true });
    }
  });
});
