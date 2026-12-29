import { styles, defaults, type AtlasOptions } from '../../../../shared/memory-atlas'
type Options = Partial<AtlasOptions>
export function AtlasFields({
  value,
  base,
  change
}: {
  value: Options
  base: Options
  change: (o: Options) => void
}) {
  const inherited = { ...defaults, ...base }
  function set(key: keyof Options, v: string) {
    const next = { ...value }
    if (!v) delete next[key]
    else
      Object.assign(next, {
        [key]:
          key === 'length' ? Number(v) : ['slang', 'useLabels'].includes(key) ? v === '开启' : v
      })
    change(next)
  }
  function select(key: keyof Options, name: string, items: readonly string[]) {
    const label = (v: unknown) =>
      typeof v === 'boolean'
        ? v
          ? '开启'
          : '关闭'
        : v === '精简'
          ? '简洁'
          : v === '丰富'
            ? '深度'
            : String(v ?? '')
    return (
      <label className="gm-setting-row">
        <strong>{name}</strong>
        <select
          aria-label={name}
          className="gm-select"
          style={{ width: 155 }}
          value={label(value[key])}
          onChange={(e) => set(key, e.target.value)}
        >
          <option value="">继承（{label(inherited[key])}）</option>
          {items.map((i) => (
            <option key={i}>{i}</option>
          ))}
        </select>
      </label>
    )
  }
  return (
    <section className="space-y-2 text-sm">
      <h4>群友图鉴 · 归纳偏好</h4>
      {select('style', '归纳风格', styles)}
      {select('density', '内容密度', ['简洁', '标准', '深度'])}
      {select('length', '一句话印象字数上限', ['15', '25', '35', '50'])}
      <small>
        简洁约 4～6 条，标准约 8～15 条，深度约 15～30 条。按证据取舍，保存后可重新整理已有记忆。
      </small>
      <textarea
        aria-label="自定义归纳提示词"
        className="w-full rounded-md border bg-transparent p-2"
        maxLength={500}
        placeholder={
          '自定义归纳提示词，留空继承' + (inherited.instructions ? '上级指示' : '默认风格')
        }
        value={value.instructions ?? ''}
        onChange={(e) => set('instructions', e.target.value)}
      />
      {select('slang', '保留成人话题与群内黑话', ['开启', '关闭'])}
      <small>
        仅限成年群聊，保留非露骨的讨论语境。补充旧内容时可按范围重新分析，会消耗模型额度。
      </small>
      {select('useLabels', '归纳时发送手动标签', ['开启', '关闭'])}
      <small>
        开启后会把手动标签发送给所选模型（可能为外部服务），仅用于趣味归纳。更换风格后可直接重新整理已有记忆。
      </small>
    </section>
  )
}
