<div align="center">

  <h1>lite-template</h1>

  <p>
    <b>Zero-dependency, async-native JavaScript template engine with EJS-compatible syntax.</b><br/>
    Direct <code>AsyncFunction</code> compilation with native <code>await</code> and recursive file includes.
  </p>

  <p>
    <a href="https://www.npmjs.com/package/lite-template"><img src="https://img.shields.io/npm/v/lite-template.svg?style=flat-square&color=CB3837" alt="npm version"></a>
    <a href="https://www.npmjs.com/package/lite-template?activeTab=versions"><img src="https://img.shields.io/npm/dm/lite-template.svg?style=flat-square&color=38bd24" alt="monthly downloads"></a>
    <a href="https://github.com/docmd-io/lite-template"><img src="https://img.shields.io/github/stars/docmd-io/lite-template?style=flat-square&logo=github" alt="GitHub stars"></a>
    <a href="https://github.com/docmd-io/lite-template/blob/main/LICENSE"><img src="https://img.shields.io/github/license/docmd-io/lite-template.svg?style=flat-square&color=A31F34" alt="MIT licence"></a>
  </p>

  <p><b>
    <a href="https://docs.docmd.io/lite-template/">Documentation</a> &nbsp;•&nbsp;
    <a href="https://www.npmjs.com/package/lite-template">npm</a> &nbsp;•&nbsp;
    <a href="https://github.com/docmd-io/lite-template/issues">Issues</a>
  </b></p>

</div>

## Install

```bash
npm install lite-template
```

## Quick Start

```ts
import { render } from 'lite-template';

const html = await render('<h2>Hello, <%= name %></h2>', {
  name: 'world'
});
```

## Capabilities

* **Async-native execution:** Supports `await` directly inside `<% ... %>` and `<%= ... %>` template tags without blocking the event loop.
* **Direct compilation:** Compiles templates into reusable async functions via `compile()` with zero external dependencies.
* **Built-in includes:** Supports recursive `include()` resolution when `filename` is supplied to `render()`.
* **Modern ESM:** Written in TypeScript for Node.js, modern browsers, and Cloudflare Workers.

**[Read the full lite-template documentation →](https://docs.docmd.io/lite-template/)**

## Ecosystem

`lite-template` is an independent library maintained within the [docmd](https://github.com/docmd-io/docmd) ecosystem.

## Licence

MIT Licence. See [LICENSE](https://github.com/docmd-io/lite-template/blob/main/LICENSE) for details.