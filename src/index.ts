const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (
  ...args: string[]
) => (...args: any[]) => Promise<string>;

const ESCAPE_TEST_RE = /[&<>"']/;
const ESCAPE_REPLACE_RE = /[&<>"']/g;
const ESCAPE_MAP: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#039;',
};

export function escapeHtml(val: unknown): string {
  if (typeof val === 'string') {
    return ESCAPE_TEST_RE.test(val)
      ? val.replace(ESCAPE_REPLACE_RE, (ch) => ESCAPE_MAP[ch])
      : val;
  }
  if (typeof val === 'number' || typeof val === 'boolean') {
    return String(val);
  }
  if (val === null || val === undefined) {
    return '';
  }
  const str = String(val);
  return ESCAPE_TEST_RE.test(str)
    ? str.replace(ESCAPE_REPLACE_RE, (ch) => ESCAPE_MAP[ch])
    : str;
}

export interface TemplateOptions {
  /** Path of the current template file (enables relative `include()` resolution). */
  filename?: string | null;
  /** Optional root directory (or directories) that `include()` paths may not traverse outside of (CWE-22 guard). */
  root?: string | string[];
  /** Enable built-in LRU template & mtime-validated file caching (default: true). */
  cache?: boolean;
  /** Print generated JS source to stderr on compilation failure (default: false). */
  debug?: boolean;
  /** Virtual template resolver `(name, parentFilename) => { template, filename? } | null`. */
  includer?: (
    name: string,
    parentFilename: string | null
  ) => { template: string; filename?: string } | null | undefined;
  /** Hook run on raw included file contents before compilation. */
  preprocessor?: (content: string, filename: string) => string;
  /** Internal recursion depth counter for circular include protection. */
  _depth?: number;
}

export type CompiledTemplate = (data?: Record<string, any>) => Promise<string>;

const MAX_COMPILED_CACHE = 512;
const MAX_FILE_CACHE = 256;
const MAX_INCLUDE_DEPTH = 32;

const compiledCache = new Map<string, CompiledTemplate>();
const fileCache = new Map<string, { mtimeMs: number; size: number; content: string }>();

let nodeFsModPromise: Promise<{
  fsPromises: typeof import('node:fs').promises;
  path: typeof import('node:path');
}> | null = null;

function getNodeModules() {
  if (!nodeFsModPromise) {
    nodeFsModPromise = Promise.all([import('node:fs'), import('node:path')]).then(([fsMod, pathMod]) => ({
      fsPromises: fsMod.promises,
      path: pathMod,
    }));
  }
  return nodeFsModPromise;
}

function lruSet<K, V>(map: Map<K, V>, max: number, key: K, val: V): void {
  if (map.has(key)) {
    map.delete(key);
  } else if (map.size >= max) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, val);
}

/**
 * Flush built-in compiled template and partial file caches.
 */
export function clearCache(): void {
  compiledCache.clear();
  fileCache.clear();
}

const BARE_IDENT_RE = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/;
const JS_KEYWORDS = new Set([
  'true', 'false', 'null', 'undefined', 'NaN', 'Infinity',
  'this', 'super', 'arguments', 'void', 'typeof', 'delete',
  'await', 'yield', 'new', 'return', 'throw', 'break', 'continue',
  'debugger', 'function', 'class', 'var', 'let', 'const', 'if', 'else',
  'for', 'while', 'do', 'switch', 'case', 'default', 'try', 'catch', 'finally', 'in', 'of', 'instanceof',
]);

function escapeTemplateLiteralChunk(chunk: string): string {
  return chunk.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$/g, '\\$');
}

/**
 * Compiles an EJS-style template string into a reusable async function.
 * Supports: <% js %>, <%_ js %>, <%= escaped %>, <%- unescaped %>, <%# comment %>, -%>, _%>
 */
export function compile(template: string, options: TemplateOptions = {}): CompiledTemplate {
  const tplStr = typeof template === 'string' ? template : String(template ?? '');
  const useCache = options.cache !== false;

  if (useCache) {
    const hit = compiledCache.get(tplStr);
    if (hit) {
      // Refresh LRU position
      compiledCache.delete(tplStr);
      compiledCache.set(tplStr, hit);
      return hit;
    }
  }

  // Fast path: static template without any EJS tags or literal escapes
  if (!tplStr.includes('<%') && !tplStr.includes('%%>')) {
    const staticFn: CompiledTemplate = async () => tplStr;
    if (useCache) lruSet(compiledCache, MAX_COMPILED_CACHE, tplStr, staticFn);
    return staticFn;
  }

  let code = '';
  const regex = /<%%|<%(=|-|_|#)?([\s\S]*?)([-_])?%>/g;
  let cursor = 0;
  let trimNextNewline = false;
  let trimNextWhitespace = false;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(tplStr)) !== null) {
    let textBefore = tplStr.slice(cursor, match.index);
    if (trimNextNewline) {
      textBefore = textBefore.replace(/^\r?\n/, '');
      trimNextNewline = false;
    } else if (trimNextWhitespace) {
      textBefore = textBefore.replace(/^\s+/, '');
      trimNextWhitespace = false;
    }

    if (match[0] === '<%%') {
      if (textBefore) {
        code += `__out += \`${escapeTemplateLiteralChunk(textBefore.replace(/%%>/g, '%>'))}\`;\n`;
      }
      code += `__out += '<%';\n`;
      cursor = match.index + 3;
      continue;
    }

    const type = match[1];
    const closeFlag = match[3];
    let rawBody = match[2];

    // If `match[3]` greedily stole a trailing `-` or `_` that belonged to an empty tag like `<%- -%>`
    // that is fine: `rawBody.trim()` handles the remaining expression cleanly.
    const script = rawBody.trim();

    if (type === '_' && textBefore) {
      textBefore = textBefore.replace(/[ \t]+$/, '');
    }

    if (textBefore) {
      code += `__out += \`${escapeTemplateLiteralChunk(textBefore.replace(/%%>/g, '%>'))}\`;\n`;
    }

    if (type === '#') {
      // Comment tag: ignore completely
    } else if (type === '=') {
      if (script) {
        if (BARE_IDENT_RE.test(script) && !JS_KEYWORDS.has(script)) {
          code += `{ const __v = typeof ${script} !== 'undefined' ? ${script} : undefined; if (__v !== undefined && __v !== null) __out += escapeHtml(__v); }\n`;
        } else {
          code += `{ const __v = (${script}); if (__v !== undefined && __v !== null) __out += escapeHtml(__v); }\n`;
        }
      }
    } else if (type === '-') {
      if (script) {
        if (BARE_IDENT_RE.test(script) && !JS_KEYWORDS.has(script)) {
          code += `{ const __v = typeof ${script} !== 'undefined' ? ${script} : undefined; if (__v !== undefined && __v !== null) __out += String(__v); }\n`;
        } else {
          code += `{ const __v = (${script}); if (__v !== undefined && __v !== null) __out += String(__v); }\n`;
        }
      }
    } else if (script) {
      // Literal JS execution (`<% ... %>` or `<%_ ... %>`)
      code += `${script}\n`;
    }

    if (closeFlag === '-') trimNextNewline = true;
    else if (closeFlag === '_') trimNextWhitespace = true;

    cursor = match.index + match[0].length;
  }

  let textAfter = tplStr.slice(cursor);
  if (trimNextNewline) {
    textAfter = textAfter.replace(/^\r?\n/, '');
  } else if (trimNextWhitespace) {
    textAfter = textAfter.replace(/^\s+/, '');
  }
  if (textAfter) {
    code += `__out += \`${escapeTemplateLiteralChunk(textAfter.replace(/%%>/g, '%>'))}\`;\n`;
  }

  const wrappedCode = `let __out = '';\nwith (__data || {}) {\n${code}\nreturn __out;\n}`;

  let fn: (...args: any[]) => Promise<string>;
  try {
    fn = new AsyncFunction('__data', 'escapeHtml', wrappedCode);
  } catch (e: any) {
    if (options.debug) {
      console.error(
        'COMPILATION ERROR CODE:\n' +
          wrappedCode
            .split('\n')
            .map((l, i) => `${i + 1}: ${l}`)
            .join('\n')
      );
    }
    if (e && typeof e === 'object') {
      Object.defineProperty(e, 'templateCode', { value: wrappedCode, enumerable: false });
    }
    throw e;
  }

  const compiled: CompiledTemplate = function (data?: Record<string, any>) {
    return fn(data, escapeHtml);
  };

  if (useCache) {
    lruSet(compiledCache, MAX_COMPILED_CACHE, tplStr, compiled);
  }

  return compiled;
}

function assertWithinRoot(
  pathMod: typeof import('node:path'),
  targetPath: string,
  rootOpt: string | string[]
): void {
  const roots = Array.isArray(rootOpt) ? rootOpt : [rootOpt];
  const resolvedTarget = pathMod.resolve(targetPath);
  const allowed = roots.some((r) => {
    const resolvedRoot = pathMod.resolve(r);
    return (
      resolvedTarget === resolvedRoot ||
      resolvedTarget.startsWith(resolvedRoot + pathMod.sep)
    );
  });
  if (!allowed) {
    throw new Error(`Include path "${targetPath}" escapes configured template root`);
  }
}

/**
 * Built-in include function for file-based template inclusion.
 */
async function builtinInclude(
  parentFilename: string | null,
  parentData: any,
  options: TemplateOptions,
  name: string,
  includeData: any = {}
): Promise<string> {
  if (typeof name !== 'string' || !name || name.includes('\0')) {
    throw new Error('Invalid template include path');
  }

  const depth = (options._depth ?? 0) + 1;
  if (depth > MAX_INCLUDE_DEPTH) {
    throw new Error(`Maximum template include depth (${MAX_INCLUDE_DEPTH}) exceeded (possible circular include: "${name}")`);
  }

  const extName = !name.endsWith('.ejs') ? name + '.ejs' : name;

  // Custom includer support (e.g. for virtual file systems or memory templates)
  if (options.includer) {
    const res = options.includer(extName, parentFilename);
    if (res && typeof res.template === 'string') {
      const mergedData = { ...parentData, ...includeData };
      delete mergedData.include;
      return await render(res.template, mergedData, {
        ...options,
        filename: res.filename || parentFilename,
        _depth: depth,
      });
    }
  }

  const { fsPromises, path } = await getNodeModules();

  let targetPath: string;
  if (parentFilename) {
    targetPath = path.resolve(path.dirname(parentFilename), extName);
  } else if (options.root) {
    const primaryRoot = Array.isArray(options.root) ? options.root[0] : options.root;
    targetPath = path.resolve(primaryRoot, extName);
  } else {
    targetPath = path.resolve(extName);
  }

  if (options.root) {
    assertWithinRoot(path, targetPath, options.root);
  }

  let content: string;
  const useCache = options.cache !== false;

  if (useCache) {
    const stat = await fsPromises.stat(targetPath);
    const cached = fileCache.get(targetPath);
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      content = cached.content;
    } else {
      content = await fsPromises.readFile(targetPath, 'utf8');
      lruSet(fileCache, MAX_FILE_CACHE, targetPath, {
        mtimeMs: stat.mtimeMs,
        size: stat.size,
        content,
      });
    }
  } else {
    content = await fsPromises.readFile(targetPath, 'utf8');
  }

  if (options.preprocessor) {
    content = options.preprocessor(content, targetPath);
  }

  const mergedData = { ...parentData, ...includeData };
  delete mergedData.include;

  return await render(content, mergedData, {
    ...options,
    filename: targetPath,
    _depth: depth,
  });
}

/**
 * Renders an EJS-style template string with data.
 */
export async function render(
  template: string,
  data: Record<string, any> = {},
  options: TemplateOptions = {}
): Promise<string> {
  const fn = compile(template, options);
  const safeData = data && typeof data === 'object' ? data : {};
  const filename = options.filename || safeData.__filename || null;

  const enriched: Record<string, any> = {
    locals: safeData,
    ...safeData,
    __filename: filename,
  };

  if ((filename || options.includer || options.root) && !enriched.include) {
    enriched.include = (name: string, includeData: any = {}) =>
      builtinInclude(filename, enriched, options, name, includeData);
  }

  return await fn(enriched);
}

export default {
  render,
  compile,
  escapeHtml,
  clearCache,
};