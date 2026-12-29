import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { htmlRenderService } from '../services/html-render-service'
import type { FriendCardData } from '../../shared/memory-atlas'

const esc = (s: string) =>
  String(s).slice(0, 120).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
const base =
  'body{margin:0;font:28px/1.5 "PingFang SC","Microsoft Yahei",sans-serif;overflow-wrap:anywhere}main{padding:48px;min-height:800px;display:flex;flex-direction:column}header,footer,aside{display:flex;align-items:center;justify-content:space-between;font-size:22px}aside{justify-content:flex-start;gap:22px;margin-top:54px;font-size:34px;font-weight:bold}img,i{border-radius:50%;width:96px;height:96px;object-fit:cover}i{font:56px/96px Georgia;text-align:center;background:#ffffff60}h1{font-size:56px;line-height:1.2;margin:32px 0 10px}p{margin:15px 0;font-size:31px}article{padding:24px 28px;margin-top:22px}b{display:block;font-size:24px;margin-bottom:8px}footer{padding-top:54px;margin-top:auto}span{font-size:23px;margin-right:18px;display:inline-block}'
const skins = [
  'main{background:linear-gradient(155deg,#c8efda,#f8f7ee 56%);color:#123f35}header,b,span{color:#137358}article{background:#ffffffcc;border-radius:24px}header{border-bottom:2px solid #137358;padding-bottom:20px}',
  'main{color:#e8f3ff;background:radial-gradient(circle at 95% 18%,#423786,#11172f 48%)}header,b,h1{color:#a6ffca}article{background:#1d2545;border-left:7px solid #b79cff}aside{justify-content:center;flex-direction:column}img,i{border:5px double #a6ffca;width:132px;height:132px;line-height:132px}h1{text-align:center}footer,span{color:#cfbbff}',
  'main{background:#ffe55e;color:#221a30}header{font-weight:900}h1{background:#241935;color:white;transform:rotate(-3deg);padding:16px;width:fit-content}article{background:#fffaf4;border:4px solid;box-shadow:8px 8px #241935}article:nth-of-type(even){background:#ffe0f5;transform:rotate(1deg)}span{background:#ac93ff;border:2px solid;border-radius:32px;padding:4px 14px}img,i{border:4px solid;transform:rotate(8deg)}'
]
export async function renderFriendCard(d: FriendCardData) {
  const index = [0, 1, 2].includes(d.theme) ? d.theme : 0
  const avatar =
    d.avatar && /^data:image\/(?:png|jpeg|webp);base64,[a-z0-9+/=]+$/i.test(d.avatar)
      ? '<img src="' + d.avatar + '">'
      : '<i>✦</i>'
  const html =
    '<main><header>群友图鉴 <strong>' +
    ['FIELD NOTES', 'PLAYER FILE', 'SOCIAL CLUB'][index] +
    '</strong></header><aside>' +
    avatar +
    esc(d.name || '群友') +
    '</aside>' +
    (d.title ? '<h1>' + esc(d.title) + '</h1>' : '') +
    '<p>' +
    esc(d.impression) +
    '</p><div>' +
    d.tags
      .slice(0, 5)
      .map((t) => '<span># ' + esc(t) + '</span>')
      .join('') +
    '</div>' +
    d.blocks
      .slice(0, 8)
      .map(
        (b, i) =>
          '<article><b>0' + (i + 1) + '　' + esc(b.title) + '</b>' + esc(b.text) + '</article>'
      )
      .join('') +
    '<footer><strong>✦ TraceMemo</strong>' +
    esc(d.range) +
    '</footer></main>'
  const root = await mkdtemp(join(tmpdir(), 'tm-card-'))
  try {
    const result = await htmlRenderService.renderExtensionHtmlToPng({
      extensionDataRoot: root,
      html,
      css: base + skins[index],
      width: 720,
      maxHeight: 5600
    })
    if (result.truncated) throw new Error('图片过长，请减少展示模块')
    return 'data:image/png;base64,' + (await readFile(result.path)).toString('base64')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}
