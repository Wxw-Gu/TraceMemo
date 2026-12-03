#!/usr/bin/env node
/**
 * DPI 渲染探针构建器。
 *
 * 把真实的 `HtmlRenderService` 用 esbuild 打成 Electron 主进程可 require 的 CJS，
 * 避免为了一个探针去跑整包 electron-vite build。
 * electron 保持 external，其余（fs-extra / pngjs 等）也 external，运行时走 worktree 的 node_modules。
 */
import { build } from 'esbuild'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '../..')

await build({
  entryPoints: [path.join(root, 'src/main/services/html-render-service.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  outfile: path.join(here, '.build/html-render.cjs'),
  external: ['electron', 'fs-extra'],
  logLevel: 'info'
})

console.log('built:', path.join(here, '.build/html-render.cjs'))
